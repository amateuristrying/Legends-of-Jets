package com.amateuristrying.legends

import android.content.res.AssetManager
import android.graphics.BitmapFactory
import android.opengl.GLES30.*
import android.opengl.GLSurfaceView
import android.opengl.GLUtils
import java.nio.ByteBuffer
import java.nio.ByteOrder
import javax.microedition.khronos.egl.EGLConfig
import javax.microedition.khronos.opengles.GL10
import kotlin.math.*

private val zero = Vec(0f,0f,0f)

data class Frame(
    val type: Int, val paint: Int, val time: Float, val spin: Float,
    val pilot: Pose? = null, val rival: Pose? = null, val gate: Int? = null,
    val boost: Float = 0f, val ice: Boolean = false, val cockpit: Boolean = false
)

private class Basis(yaw: Float, pitch: Float, bank: Float = 0f) {
    val front = forward(yaw,pitch)
    private val x = Vec(cos(yaw),0f,-sin(yaw))
    private val y = Vec(-sin(yaw)*sin(pitch),cos(pitch),-cos(yaw)*sin(pitch))
    val right = x*cos(bank) + y*sin(bank)
    val up = y*cos(bank) - x*sin(bank)
}

/** Matching camera projection for GLES and the native HUD. */
class Camera(frame: Frame, val aspect: Float) {
    private val pilot = frame.pilot
    val studio = pilot == null
    private val basis = if (pilot == null) Basis(2.24f+frame.spin,-.32f)
        else Basis(pilot.yaw, pilot.pitch - if (frame.cockpit) 0f else .076f,
            pilot.bank * if (frame.cockpit) 1f else .18f)
    val front = basis.front
    val up = basis.up
    val right = basis.right
    val fov = if (studio) .355f else .55f + frame.boost*.083f
    val eye = when {
        pilot == null -> front * -(max(35f,67f/aspect))
        frame.cockpit -> pilot.position + up*1.5f
        else -> pilot.position - pilot.front*(40f+frame.boost*3f) + up*11f
    }

    fun project(point: Vec): Vec {
        val delta = point-eye
        val z = delta dot front
        val k = max(.1f,z)*fov
        return Vec((delta dot right)/(aspect*k), (delta dot up)/k, z)
    }
}

private class Program(assets: AssetManager, name: String) {
    val id = glCreateProgram()
    private val locations = HashMap<String,Int>()
    init {
        val ok = IntArray(1)
        fun attach(kind: Int, extension: String) {
            val shader = glCreateShader(kind)
            glShaderSource(shader,assets.open("$name.$extension").bufferedReader().use { it.readText() })
            glCompileShader(shader)
            glGetShaderiv(shader, GL_COMPILE_STATUS, ok,0)
            check(ok[0] != 0) { "$name.$extension: " + glGetShaderInfoLog(shader) }
            glAttachShader(id,shader)
            glDeleteShader(shader)
        }
        attach(GL_VERTEX_SHADER,"vert")
        attach(GL_FRAGMENT_SHADER,"frag")
        glLinkProgram(id)
        glGetProgramiv(id,GL_LINK_STATUS,ok,0)
        check(ok[0] != 0) { glGetProgramInfoLog(id) }
    }
    fun loc(key: String) = locations.getOrPut(key) { glGetUniformLocation(id,key) }
    fun set(key: String, v: Vec) = glUniform3f(loc(key),v.x,v.y,v.z)
    fun set(key: String, v: Float) = glUniform1f(loc(key),v)
    fun set(key: String, v: Int) = glUniform1i(loc(key),v)
    fun use(c: Camera, time: Float) {
        glUseProgram(id)
        set("eye",c.eye)
        set("front",c.front)
        set("right",c.right)
        set("up",c.up)
        set("fov",c.fov)
        set("aspect",c.aspect)
        set("clock",time)
    }
}

private fun bytes(size: Int): ByteBuffer = ByteBuffer.allocateDirect(size).order(ByteOrder.nativeOrder())

/** Each GL object belongs to this context and is rebuilt after context loss. */
class SkyRenderer(
    private val assets: AssetManager, private val fleet: List<Jet>, private val terrain: List<Terrain>
) : GLSurfaceView.Renderer {
    @Volatile var frame = Frame(0,0,0f,0f)
    private var aspect = 1f
    private lateinit var scene: Program
    private lateinit var jet: Program
    private val textures = IntArray(3)
    private val vao = IntArray(fleet.size + 1)
    private val buffers = IntArray(vao.size)
    private val counts = IntArray(vao.size)

    override fun onSurfaceCreated(gl: GL10?, config: EGLConfig?) {
        scene = Program(assets,"scene")
        jet = Program(assets,"jet")
        glGenVertexArrays(vao.size,vao,0)
        glGenBuffers(buffers.size,buffers,0)
        for (i in fleet.indices) {
            val data = assets.open("jet$i.mesh").use { it.readBytes() }
            require(data.isNotEmpty() && data.size % 84 == 0)
            counts[i] = data.size/28
            glBindVertexArray(vao[i])
            glBindBuffer(GL_ARRAY_BUFFER,buffers[i])
            glBufferData(GL_ARRAY_BUFFER,data.size,bytes(data.size).apply { put(data); flip() },GL_STATIC_DRAW)
            for (slot in 0..2) {
                glEnableVertexAttribArray(slot)
                glVertexAttribPointer(slot,if (slot == 2) 1 else 3, GL_FLOAT,false,28,slot*12)
            }
        }
        val indices = bytes(240*240*6*2).asShortBuffer()
        for (j in 0 until 240) for (i in 0 until 240) {
            val a = j*241+i
            indices.put(a.toShort()).put((a+241).toShort()).put((a+1).toShort())
            indices.put((a+241).toShort()).put((a+242).toShort()).put((a+1).toShort())
        }
        indices.flip()
        counts[fleet.size] = indices.remaining()
        glBindVertexArray(vao.last())
        glBindBuffer(GL_ELEMENT_ARRAY_BUFFER,buffers.last())
        glBufferData(GL_ELEMENT_ARRAY_BUFFER,indices.remaining()*2,indices,GL_STATIC_DRAW)
        glBindVertexArray(0)

        glGenTextures(3,textures,0)
        textures.forEachIndexed { i, texture ->
            glBindTexture(GL_TEXTURE_2D,texture)
            val filter = if (i == 0) GL_LINEAR else GL_NEAREST
            glTexParameteri(GL_TEXTURE_2D,GL_TEXTURE_MIN_FILTER,filter)
            glTexParameteri(GL_TEXTURE_2D,GL_TEXTURE_MAG_FILTER,filter)
            glTexParameteri(GL_TEXTURE_2D,GL_TEXTURE_WRAP_S,GL_CLAMP_TO_EDGE)
            glTexParameteri(GL_TEXTURE_2D,GL_TEXTURE_WRAP_T,GL_CLAMP_TO_EDGE)
            if (i == 0) {
                val image = assets.open("alpine.jpg").use { BitmapFactory.decodeStream(it) }
                GLUtils.texImage2D(GL_TEXTURE_2D,0,requireNotNull(image),0)
                image.recycle()
            } else {
                val grid = terrain[i-1].heights
                glTexImage2D(GL_TEXTURE_2D,0,GL_R8,Terrain.SIDE,Terrain.SIDE,0,GL_RED,
                    GL_UNSIGNED_BYTE,bytes(grid.size).apply { put(grid); flip() })
            }
        }
        glDepthFunc(GL_LEQUAL)
        check(glGetError() == GL_NO_ERROR) { "Failed to load flight assets" }
    }

    override fun onSurfaceChanged(gl: GL10?, w: Int, h: Int) {
        aspect = w.toFloat()/max(h,1)
        glViewport(0,0,w,h)
    }

    override fun onDrawFrame(gl: GL10?) {
        val f = frame
        val camera = Camera(f,aspect)
        glClear(GL_COLOR_BUFFER_BIT or GL_DEPTH_BUFFER_BIT)
        scene.use(camera,f.time)
        glActiveTexture(GL_TEXTURE0)
        glBindTexture(GL_TEXTURE_2D,textures[0])
        scene.set("backdrop",0)
        glActiveTexture(GL_TEXTURE1)
        glBindTexture(GL_TEXTURE_2D,textures[if (f.ice) 2 else 1])
        scene.set("heights",1)
        scene.set("kind",0)
        scene.set("ice",if (f.ice) 1 else 0)
        scene.set("studio",if (camera.studio) 1 else 0)
        glDisable(GL_DEPTH_TEST)
        glBindVertexArray(0)
        glDrawArrays(GL_TRIANGLES,0,3)
        glEnable(GL_DEPTH_TEST)
        if (!camera.studio) {
            scene.set("kind",1)
            scene.set("cell",Terrain.CELL)
            glBindVertexArray(vao.last())
            glDrawElements(GL_TRIANGLES,counts.last(),GL_UNSIGNED_SHORT,0)
            if (f.gate != null) {
                scene.set("kind",2)
                for (i in f.gate until min(Skyline.gates.size,f.gate+4)) {
                    val g = Skyline.gates[i]
                    scene.set("origin",g.center)
                    scene.set("angle",g.yaw)
                    scene.set("radius",g.radius)
                    scene.set("activeGate",if (i == f.gate) 1 else 0)
                    glDrawArrays(GL_TRIANGLE_STRIP,0,258)
                }
            }
        }
        jet.use(camera,f.time)
        jet.set("studio",if (camera.studio) 1f else 0f)
        jet.set("opacity",1f)
        jet.set("night",0f)
        jet.set("atmo",if (f.ice) 0 else 1)
        jet.set("lightDir",if (camera.studio) Vec(-.41f,.65f,-.79f) else Vec(-.65f,.55f,.7f))
        glUniform2f(jet.loc("offset"), if (camera.studio && aspect>1.2f) .305f else 0f,
            if (camera.studio) .10f else 0f)
        if (!f.cockpit || camera.studio) {
            drawJet(f.pilot ?: Pose(zero),f.type,f.paint,f.boost,camera.studio)
        }
        f.rival?.let { drawJet(it,(f.type+1)%fleet.size,3,.53f,false) }
        glBindVertexArray(0)
    }

    private fun drawJet(p: Pose, type: Int, finish: Int, thrust: Float, studio: Boolean) {
        val spec = fleet[type]
        val size = if (studio) min(1f,11.5f/spec.span) else spec.size
        val axes = Basis(p.yaw,p.pitch,p.bank)
        jet.set("axisX",axes.right*size)
        jet.set("axisY",axes.up*size)
        jet.set("axisZ",axes.front*size)
        jet.set("origin",p.position)
        jet.set("paint",spec.finishes[finish].paint)
        jet.set("accent",spec.finishes[finish].accent)
        jet.set("span",spec.span)
        jet.set("boost",thrust)
        glBindVertexArray(vao[type])
        glDrawArrays(GL_TRIANGLES,0,counts[type])
    }
}
