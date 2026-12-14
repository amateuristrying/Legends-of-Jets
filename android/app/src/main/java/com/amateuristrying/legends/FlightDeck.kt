package com.amateuristrying.legends

import android.content.Context
import android.graphics.*
import android.graphics.drawable.GradientDrawable
import android.graphics.drawable.StateListDrawable
import android.opengl.GLSurfaceView
import android.os.Build
import android.util.TypedValue
import android.view.*
import android.widget.Button
import android.widget.FrameLayout
import java.util.Locale
import kotlin.math.*

private const val GOLD = 0xffffbd49.toInt()
private const val INK = 0xff081728.toInt()
private const val PALE = 0xffc4d5e4.toInt()
private const val MINT = 0xff63ffd3.toInt()
private const val RED = 0xffff735c.toInt()
private const val WHITE = Color.WHITE
private val heavy = Typeface.create("sans-serif-black", Typeface.ITALIC)
private val medium = Typeface.create("sans-serif-medium", Typeface.NORMAL)
private val mono = Typeface.create(Typeface.MONOSPACE,Typeface.BOLD)

private fun clock(t: Float): String {
    val cs = (t*100).toInt()
    return String.format(Locale.US,"%02d:%02d.%02d", cs/6000,cs/100%60,cs%100)
}

/** UI and simulation run on the main thread. Only immutable Frames cross to GL. */
class FlightDeck(context: Context) : FrameLayout(context), Choreographer.FrameCallback {
    private val pilot = PilotStore(context)
    private val audio = FlightAudio()
    private val maps = listOf(Terrain(false),Terrain(true))
    private val renderer = SkyRenderer(context.assets,pilot.fleet,maps)
    private val surface = GLSurfaceView(context).apply {
        setEGLContextClientVersion(3)
        setEGLConfigChooser(8,8,8,8,24,0)
        preserveEGLContextOnPause = true
        setRenderer(renderer)
        renderMode = GLSurfaceView.RENDERMODE_WHEN_DIRTY
    }
    private val choreographer = Choreographer.getInstance()
    private val overlay = Instruments()
    private var running = false
    private var lastTick = 0L
    private var lastDraw = 0L
    private var spin = 0f
    private var time = 0f
    private var flight: Flight? = null
    private var best = pilot.splits
    private var record = pilot.record
    private var input = Control()
    private var dragging = false
    private var margin = 0f
    private var unit = 1f
    private var w = 800f
    private var h = 400f
    private val stage get() = flight?.stage ?: Stage.HANGAR
    private val narrow get() = w/h <= 1.2f
    private val map get() = maps[if (pilot.ice) 1 else 0]
    private var lastWidth = 0
    private var lastHeight = 0

    init {
        isMotionEventSplittingEnabled = true
        addView(surface)
        addView(overlay)
        setOnApplyWindowInsetsListener { _, insets ->
            if (Build.VERSION.SDK_INT >= 28) {
                val cutout = insets.displayCutout
                val inset = max(cutout?.safeInsetLeft ?: 0,cutout?.safeInsetRight ?: 0).toFloat()
                if (inset != margin) {
                    margin = inset
                    configure(width,height)
                }
            }
            insets
        }
    }

    override fun onSizeChanged(width: Int, height: Int, oldWidth: Int, oldHeight: Int) {
        super.onSizeChanged(width,height,oldWidth,oldHeight)
        // Child changes must happen outside traversal.
        post { if (width == this.width && height == this.height) configure(width,height) }
    }

    private fun configure(width: Int,height: Int) {
        if (width <= 0 || height <= 0) return
        lastWidth = width
        lastHeight = height
        val available = width-2*margin
        unit = min(available/800f,height/400f)
        w = available/unit
        h = height/unit
        controls()
    }

    fun wake() {
        if (running) return
        running = true
        surface.onResume()
        lastTick = 0L
        choreographer.postFrameCallback(this)
    }

    fun sleep() {
        interrupt()
        running = false
        choreographer.removeFrameCallback(this)
        surface.onPause()
        audio.enable(false)
    }

    fun interrupt() {
        if (stage == Stage.RUNNING) {
            flight?.pause()
            controls()
        }
        clearTouches()
    }

    private fun clearTouches() {
        input = Control()
        dragging = false
        overlay.release()
    }

    fun back(): Boolean {
        when (stage) {
            Stage.HANGAR -> return false
            Stage.RUNNING -> interrupt()
            Stage.PAUSED -> resume()
            Stage.RESULTS -> hangar()
        }
        return true
    }

    private fun hangar() {
        flight = null
        best = pilot.splits
        record = pilot.record
        controls()
    }

    private fun launch() {
        best = pilot.splits
        record = pilot.record
        flight = Flight(pilot.jet,pilot.mode,pilot.ice,map::height,audio::cue)
        lastTick = 0L
        controls()
        audio.cue(Cue.START)
    }

    private fun resume() {
        lastTick = 0L
        flight?.resume()
        controls()
    }

    override fun doFrame(frameTimeNanos: Long) {
        if (!running) return
        choreographer.postFrameCallback(this)
        val elapsed = if (lastTick == 0L) 0.0 else (frameTimeNanos-lastTick)*1e-9
        lastTick = frameTimeNanos
        val f = flight
        if (stage == Stage.RUNNING && f != null) {
            f.advance(elapsed,input)
            audio.jetSpeed = f.speed/128f
            if (f.stage == Stage.RESULTS) {
                pilot.record(f)
                audio.jetSpeed = 0f
                controls()
            }
        } else if (f == null && !dragging) {
            time += min(.1,elapsed).toFloat()
        }
        if (stage != Stage.RUNNING && lastDraw > 0L &&
            (f != null || (!dragging && frameTimeNanos-lastDraw < 32_000_000))) return
        lastDraw = frameTimeNanos
        renderer.frame = Frame(pilot.type,pilot.finish,f?.seconds ?: time,
            spin+.13f*sin(time*.52f),f?.pilot,if (f?.combat == true) f.rival else null,
            if (f?.mode == Mode.SPRINT) f.splits.size else null, f?.thrust ?: 0f,pilot.ice,pilot.cockpit)
        surface.requestRender()
        if (f != null) overlay.invalidate()
    }

    private fun change(action: () -> Unit) {
        action()
        pilot.save()
        best = pilot.splits
        controls()
    }

    // Separate Android buttons give each held control an independent pointer stream.
    private fun button(label: String, x: Float, y: Float, width: Float, height: Float,
                       size: Float = 13f, selected: Boolean = false, primary: Boolean = false,
                       desc: String = label, held: ((Boolean)->Unit)? = null,
                       action: ()->Unit = {}) {
        // Let View position its background independently of the text scroll offset.
        fun surface(pressed: Boolean) = GradientDrawable().apply {
            cornerRadius = 7f * unit
            setColor(when {
                pressed -> 0xffffda82.toInt()
                primary -> GOLD
                selected -> 0xef243040.toInt()
                else -> 0xca0a1929.toInt()
            })
            val stroke = if (selected) 2f * unit else unit
            setStroke(stroke.roundToInt().coerceAtLeast(1), if (selected) GOLD else 0x4cf0faff)
        }
        val b = object : Button(context) {
            override fun setPressed(pressed: Boolean) {
                val changed = isPressed != pressed
                super.setPressed(pressed)
                if (changed) held?.invoke(pressed)
            }
        }.apply {
            isAllCaps = false
            text = label
            contentDescription = desc
            typeface = if (primary) heavy else medium
            gravity = Gravity.CENTER
            minWidth = 0
            minHeight = 0
            minimumHeight = 0
            minimumWidth = 0
            stateListAnimator = null
            backgroundTintList = null
            background = StateListDrawable().apply {
                addState(intArrayOf(android.R.attr.state_pressed), surface(true))
                addState(intArrayOf(), surface(false))
            }
            isSelected = selected
            setPadding(0,0,0,0)
            maxLines = 1
            setHorizontallyScrolling(false)
            setTextSize(TypedValue.COMPLEX_UNIT_PX,size*unit)
            setTextColor(android.content.res.ColorStateList(
                arrayOf(intArrayOf(android.R.attr.state_pressed),intArrayOf()),
                intArrayOf(INK,if (primary) INK else if (selected) GOLD else WHITE)))
            setOnClickListener { action() }
        }
        addView(b,LayoutParams((width*unit).roundToInt(),(height*unit).roundToInt()).apply {
            leftMargin = (margin+x*unit).roundToInt()
            topMargin = (y*unit).roundToInt()
            gravity = Gravity.TOP or Gravity.LEFT
        })
    }

    private fun controls() {
        clearTouches()
        lastDraw = 0L
        audio.enable(running && pilot.sound && (stage == Stage.RUNNING || stage == Stage.RESULTS))
        overlay.invalidate()
        if (lastWidth == 0 || lastHeight == 0) return
        if (childCount>2) removeViews(2,childCount-2)
        val soundText = if (pilot.sound) "Sound on" else "Muted"
        when (stage) {
            Stage.HANGAR -> {
                button(if (pilot.ice) "Frostline Reach  ›" else "Ember Canyon  ›",w-268,17f,155f,44f) {
                    change { pilot.ice = !pilot.ice }
                }
                button(soundText,w-108,17f,84f,44f) { change { pilot.sound = !pilot.sound } }
                val y = if (narrow) h*.29f else h*.454f
                button("‹",if (narrow) 25f else w*.344f,if (narrow) y-23 else h*.62f,46f,50f,30f,desc="Previous jet") {
                    change { pilot.cycle(-1) }
                }
                button("›",w-69,if (narrow) y-23 else h*.62f,46f,50f,30f,desc="Next jet") { change { pilot.cycle(1) } }
                val sy = if (narrow) h-245 else h-164
                button("Paint   /   "+pilot.jet.finishes[pilot.finish].name+"   ›",26f,sy,166f,43f,13f) {
                    change { pilot.repaint((pilot.finish+1)%pilot.jet.finishes.size) }
                }
                val segment = (w-227)/4
                for (m in Mode.entries) {
                    button(m.title,26+m.ordinal*segment,h-76,segment-6,53f,14f,pilot.mode == m) {
                        change { pilot.mode = m }
                    }
                }
                button("FLY     ›",w-191,h-76,165f,53f,21f,primary=true,action=::launch)
            }
            Stage.RUNNING -> {
                button("II",w-74,18f,52f,46f,18f,desc="Pause",action=::interrupt)
                button(if (pilot.cockpit) "Chase" else "Cockpit",w-168,18f,88f,46f) {
                    change { pilot.cockpit = !pilot.cockpit }
                }
                button("BOOST",w-105,h-108,81f,81f,15f,primary=true,held={ input=input.copy(boost=it) })
                button("BRAKE",w-191,h-88,78f,61f,held={input=input.copy(brake=it)})
                if (flight?.combat == true) button("PULSE",w-110,h-182,86f,68f,15f,selected=true,
                    held={input=input.copy(pulse=it)})
            }
            Stage.PAUSED, Stage.RESULTS -> {
                val paused = stage == Stage.PAUSED
                val center = w/2
                val y = h/2+67
                button("Hangar",center-229,y,140f,52f,action=::hangar)
                if (paused) {
                    button("Restart",center-78,y,140f,52f,action=::launch)
                    button("RESUME",center+73,y,156f,52f,17f,primary=true,action=::resume)
                    button(soundText,center-145,y+64,135f,44f) { change { pilot.sound = !pilot.sound } }
                    button(if (pilot.invert) "Pitch inverted" else "Pitch normal",center,y+64,145f,44f) {
                        change { pilot.invert = !pilot.invert }
                    }
                } else button("FLY AGAIN",center-75,y,304f,52f,18f,primary=true,action=::launch)
            }
        }
    }

    private inner class Instruments : View(context) {
        private val paint = Paint(Paint.ANTI_ALIAS_FLAG)
        private val path = Path()
        private var pointer = -1
        private var sx = 104f
        private var sy = 0f
        private var prevX = 0f


        private fun Canvas.label(value: String,x: Float,y: Float,size: Float,
                                 color: Int = WHITE,font: Typeface = medium,
                                 center: Boolean = false,spacing: Float = 0f) {
            paint.style = Paint.Style.FILL
            paint.color = color
            paint.typeface = font
            paint.letterSpacing = spacing
            paint.textSize = size
            paint.textAlign = if (center) Paint.Align.CENTER else Paint.Align.LEFT
            drawText(value,x,y,paint)
        }

        private fun Canvas.line(x: Float,y: Float,u: Float,v: Float,color: Int,stroke: Float = 1.5f) {
            paint.color = color
            paint.strokeWidth = stroke
            paint.style = Paint.Style.STROKE
            drawLine(x,y,u,v,paint)
        }

        private fun Canvas.circle(x: Float,y: Float,r: Float,color: Int,stroke: Float = 0f) {
            paint.color = color
            paint.style = if (stroke > 0) Paint.Style.STROKE else Paint.Style.FILL
            paint.strokeWidth = stroke
            drawCircle(x,y,r,paint)
        }

        override fun onDraw(canvas: Canvas) = with(canvas) {
            save()
            translate(margin,0f)
            scale(unit,unit)
            val f = flight
            if (f == null) hangarPanel() else if (f.stage == Stage.RUNNING) hud(f) else summary(f)
            restore()
        }

        private fun Canvas.hangarPanel() {
            val x0 = -margin/unit
            paint.style = Paint.Style.FILL
            paint.color = WHITE
            paint.shader = LinearGradient(0f,0f,if (narrow) 0f else w*.57f,if (narrow) h*.85f else 0f,
                if (narrow) 0x00041221 else 0xe7051424.toInt(),
                if (narrow) 0xda051120.toInt() else 0x00051220,Shader.TileMode.CLAMP)
            drawRect(x0,0f,w-x0,h,paint)
            paint.shader = LinearGradient(0f,h-210,0f,h,0x00051322,0xfa04101b.toInt(),Shader.TileMode.CLAMP)
            drawRect(x0,0f,w-x0,h,paint)
            paint.shader = null
            for (i in 0..2) {
                val x = 26f+i*9f
                line(x,47f,x+11f,26f,GOLD,5f)
            }
            label("LEGENDS OF JETS",72f,46f,23f,WHITE,heavy)
            val base = if (narrow) h-411 else h*.248f
            val jet = pilot.jet
            label("0${pilot.type+1}  /  05     "+jet.role,28f,base,10.7f,GOLD,medium,false,.085f)
            label(jet.name,25f,base+45,if (pilot.type == 4) 32f else 36f,WHITE,heavy)
            fun bar(label: String,value: Float, y: Float,number: String) {
                label(label,28f,y,11f,PALE,medium,false,.08f)
                line(81f,y-4,201f,y-4,0x55b9cde0,4f)
                line(81f,y-4,81+120*value,y-4,WHITE,4f)
                label(number,213f,y,12f,WHITE,mono)
            }
            bar("SPEED",jet.speed/128f,base+72,jet.speed.toInt().toString())
            bar("TURN",jet.turn/1.32f,base+92,jet.turn.toString())
            bar("FUEL",jet.fuel/340f,base+112,jet.fuel.toInt().toString())
            for ((i,finish) in jet.finishes.withIndex()) {
                val p = finish.paint
                val x = 208f+i*16
                val y = if (narrow) h-224 else h-143
                circle(x,y,6f,Color.rgb(p.x,p.y,p.z))
                if (pilot.finish==i) circle(x,y,7.5f,GOLD,1.6f)
            }
            val note = when (pilot.mode) {
                Mode.SPRINT -> "10 GATES     /     BEST  "+(best.lastOrNull()?.let(::clock) ?: "—")
                Mode.DUEL -> "90 SEC     /     ${pilot.wins} WINS"
                Mode.WAVES -> "ENDLESS WAVES     /     BEST  $record"
                Mode.FREE -> "OPEN SKY     /     UNLIMITED FUEL"
            }
            label(note,28f,h-92,11f,PALE,mono)
            label("DRAG TO ORBIT",if (narrow) w*.5f else w*.66f,if (narrow) h*.42f else h*.7f,10f,PALE,medium,true,.15f)
        }

        private fun Canvas.hud(f: Flight) {
            val center = w/2
            val mid = h/2
            val status = when (f.mode) {
                Mode.SPRINT -> "GATE  ${f.splits.size+1} / 10"
                Mode.DUEL -> "DUEL   ${ceil(90-f.seconds).toInt()}s"
                Mode.WAVES -> "WAVE  ${f.score+1}"
                Mode.FREE -> "FREE FLIGHT"
            }
            paint.style = Paint.Style.FILL
            paint.color = 0xb3071626.toInt()
            drawRoundRect(22f,17f,184f,88f,7f,7f,paint)
            label(status,34f,40f,15f,GOLD,mono)
            label(clock(f.seconds),34f,69f,24f,WHITE,mono)
            if (f.combat) {
                label("SHIELD   ${f.shields}%",26f,109f,13f,WHITE,mono)
                line(27f,118f,27f+f.shields*1.55f,118f,MINT,4f)
            }
            paint.setShadowLayer(4f,0f,1f,INK)
            val heading = (Math.toDegrees(f.pilot.yaw.toDouble()).roundToInt()+360)%360
            label(heading.toString().padStart(3,'0')+"°",center,34f,17f,WHITE,mono,true)
            for (i in -6..6) line(center+i*13,42f,center+i*13,if(i%3==0) 50f else 46f,WHITE,1f)
            val speed = (f.speed*3.6f).roundToInt()
            label("$speed km/h",center-90,h-28,15f,WHITE,mono,true)
            label("${f.pilot.position.y.roundToInt()} m",center+90,h-28,15f,WHITE,mono,true)
            if (f.mode != Mode.FREE) {
                val ratio = f.fuel/pilot.jet.fuel
                line(center-36,h-34,center+36,h-34,0x806f8396.toInt(),5f)
                line(center-36,h-34,center-36+ratio*72,h-34,if (ratio<.2f) RED else GOLD,5f)
            }
            val cleared = f.pilot.position.y-map.height(f.pilot.position.x,f.pilot.position.z)
            if (cleared < 75f) label("PULL UP",center,mid-60,23f,RED,heavy,true)
            val reticleY = if (pilot.cockpit) mid else mid-h*.063f
            val tint = if (f.combat && f.aligned) MINT else WHITE
            line(center-19,reticleY,center-6,reticleY,tint)
            line(center+6,reticleY,center+19,reticleY,tint)
            circle(center,reticleY,2f,tint)
            if (pilot.cockpit) {
                for (side in listOf(-1,1)) {
                    line(center+side*100,h,center+side*205,h-57,INK,17f)
                    line(center+side*205,h-57,center+side*325,h-40,INK,17f)
                }
            }
            val view = Camera(renderer.frame,width.toFloat()/max(height,1))
            f.objective?.let { target ->
                val p = view.project(target)
                val delta = target-f.pilot.position
                val distance = delta.length().roundToInt()
                val x = center+p.x*width/(2f*unit)
                val y = mid-p.y*mid
                if (p.z > 0 && x in 36f..(w-36) && y in 52f..(h-46)) {
                    if (f.combat) {
                        val r = (mid*14/(view.fov*p.z)).coerceIn(18f,69f)
                        val c = if (f.aligned) MINT else RED
                        circle(x,y,r,c,2f)
                        line(x-26,y-r-9,x-26+f.rivalHealth*.52f,y-r-9,c,3f)
                        label("$distance m",x,y+r+18,13f,WHITE,mono,true)
                        if (f.flash>0) line(center,reticleY,x,y,tint,2f)
                    } else {
                        label("$distance m",center,74f,14f,GOLD,mono,true)
                    }
                } else {
                    val angle = atan2(-(delta dot view.up),delta dot view.right)
                    save()
                    translate(center+cos(angle)*w*.29f,mid+sin(angle)*h*.29f)
                    rotate(Math.toDegrees(angle.toDouble()).toFloat())
                    line(-8f,-10f,4f,0f,GOLD,4f)
                    line(-8f,10f,4f,0f,GOLD,4f)
                    restore()
                }
            }
            if (f.splits.isNotEmpty() && f.seconds-f.splits.last()<1.3f) {
                val split = best.getOrNull(f.splits.lastIndex)
                val gap = if (split==null) "GATE CLEAR" else String.format(Locale.US,"%+.2fs",f.splits.last()-split)
                label(gap,center,108f,19f,if (split!=null && f.splits.last()>split) GOLD else MINT,heavy,true)
            }
            if (f.seconds < 3.4f && pointer == -1) {
                label(if (f.combat) "Follow your rival · Hold Pulse on green"
                    else if (f.mode == Mode.FREE) "Drag left stick to steer · Hold Boost to accelerate"
                    else "Drag left stick to steer through the gold gates",center,h-69,14f,WHITE,medium,true)
            }
            paint.clearShadowLayer()
            val x = if (pointer == -1) 103f else sx
            val y = if (pointer == -1) h-96 else sy
            circle(x,y,64f,0x59061927)
            circle(x,y,62f,0xacf4fbff.toInt(),1.5f)
            circle(x,y,42f,0x55d4e8ff,1f)
            circle(x+input.turn*48,y-input.pitch*(if (pilot.invert) -48 else 48),25f,0xcce2eeff.toInt())
            if (f.damage>0) drawColor(Color.argb((f.damage*180).toInt(),255,48,20))
        }

        private fun Canvas.summary(f: Flight) {
            drawColor(0xcf03101d.toInt())
            val x = w/2
            val y = h/2
            label(f.mode.title.uppercase(Locale.ROOT),x,y-103,14f,GOLD,medium,true,.16f)
            label(f.result?.label ?: "Flight paused",x,y-44,46f,WHITE,heavy,true)
            val message = when (f.mode) {
                Mode.SPRINT -> "${f.splits.size} / 10 GATES     "+clock(f.seconds) +
                    if (f.result==Result.FINISH && f.seconds<(best.lastOrNull() ?: Float.MAX_VALUE)) "     NEW BEST" else ""
                Mode.DUEL -> "${f.shields}% SHIELD     "+clock(f.seconds)
                Mode.WAVES -> "${f.score} RIVALS     " + if (f.score>record) "NEW BEST" else "BEST  $record"
                Mode.FREE -> "FLIGHT TIME     "+clock(f.seconds)
            }
            label(message,x,y+1,17f,PALE,mono,true)
            label(pilot.jet.name+"     /     "+if (pilot.ice) "Frostline Reach" else "Ember Canyon",x,y+32,15f,WHITE,medium,true)
        }

        fun release() { pointer = -1 }

        override fun onTouchEvent(e: MotionEvent): Boolean {
            if (stage != Stage.RUNNING && stage != Stage.HANGAR) return false
            val index = e.actionIndex
            val id = e.getPointerId(index)
            when (e.actionMasked) {
                MotionEvent.ACTION_DOWN,MotionEvent.ACTION_POINTER_DOWN -> {
                    if (pointer!=-1) return true
                    val x = (e.getX(index)-margin)/unit
                    val y = e.getY(index)/unit
                    if (stage==Stage.RUNNING && x>w*.5f) return true
                    pointer = id
                    prevX = x
                    dragging = true
                    sx = x.coerceIn(67f,w/2)
                    sy = y.coerceIn(70f,h-68)
                    parent.requestDisallowInterceptTouchEvent(true)
                }
                MotionEvent.ACTION_MOVE -> {
                    val i = e.findPointerIndex(pointer)
                    if (i < 0) return true
                    val x = (e.getX(i)-margin)/unit
                    if (stage==Stage.HANGAR) {
                        spin += (x-prevX)*.012f
                        prevX = x
                    } else {
                        val dx = x-sx
                        val dy = sy-e.getY(i)/unit
                        val length = max(48f,hypot(dx,dy))
                        fun axis(a: Float) = sign(a)*max(0f,(abs(a)/length-.055f)/.945f)
                        input=input.copy(turn=axis(dx),pitch=axis(dy)*if (pilot.invert) -1 else 1)
                    }
                }
                MotionEvent.ACTION_CANCEL,MotionEvent.ACTION_UP,MotionEvent.ACTION_POINTER_UP -> {
                    if (e.actionMasked==MotionEvent.ACTION_CANCEL || pointer==id) {
                        input=input.copy(turn=0f,pitch=0f)
                        dragging=false
                        pointer=-1
                        parent.requestDisallowInterceptTouchEvent(false)
                    }
                }
            }
            return true
        }
    }
}
