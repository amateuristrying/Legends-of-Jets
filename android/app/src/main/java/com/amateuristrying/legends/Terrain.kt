package com.amateuristrying.legends

import kotlin.math.*

/** A periodic elevation field. Collision interpolates the same triangles as the GPU. */
class Terrain(val ice: Boolean) {
    val heights = ByteArray(SIDE * SIDE)
    init {
        for (j in 0 until SIDE) for (i in 0 until SIDE) {
            val x = if (i < SIDE/2) i else i-SIDE
            val z = if (j < SIDE/2) j else j-SIDE
            var amplitude = .54f
            var n = 0f
            for (octave in 0..4) {
                val frequency = 8 shl octave
                n += amplitude * noise(x*frequency.toFloat()/SIDE,z*frequency.toFloat()/SIDE,frequency)
                amplitude *= .51f
            }
            val ridge = (1f-abs(n*2f-1f)).coerceAtLeast(0f).pow(3)
            val detail = noise(x*.125f,z*.125f,32)
            val distance = hypot(x.toFloat(),z.toFloat())
            val rim = 260f*exp(-((distance-17f)/5f).pow(2))
            val mesa = ((n-.32f)*3.4f).coerceIn(0f,1f)
            val h = if (ice) 12+ridge*460+n*115+detail*87
                else 24+mesa*mesa*(3-2*mesa)*342+ridge*82+detail*65
            // Leave a continuous valley under the sprint, with higher peaks beyond.
            val valley = ((abs(x*CELL+130)-750f)/600f).coerceIn(0f,1f)
            val valleyFloor = 1f - ((abs(x*CELL+180f+370f*sin(z*.064f))-90f)/280f).coerceIn(0f,1f)
            val y = min(720f, (h+rim*.45f) * (.48f+.51f*valley) *
                (1f-.72f*valleyFloor) + detail*28f)
            heights[j*SIDE+i] = (y/3).roundToInt().toByte()
        }
    }

    private fun noise(x: Float, z: Float, size: Int): Float {
        val i = floor(x).toInt()
        val j = floor(z).toInt()
        fun sample(u: Int, v: Int): Float {
            var a = (u and (size-1))*374761393 + (v and (size-1))*668265263 + 8103
            a = (a xor (a ushr 13))*1274126177
            return (a ushr 8)/16777216f
        }
        fun fade(t: Float) = t*t*(3-2*t)
        val u = fade(x-i)
        val v = fade(z-j)
        return (sample(i,j)*(1-u)+sample(i+1,j)*u)*(1-v) +
            (sample(i,j+1)*(1-u)+sample(i+1,j+1)*u)*v
    }

    private fun y(i: Int, j: Int) = 3f*(heights[(j and (SIDE-1))*SIDE+(i and (SIDE-1))].toInt() and 255)

    fun height(x: Float, z: Float): Float {
        val i = floor(x/CELL).toInt()
        val j = floor(z/CELL).toInt()
        val u = x/CELL-i
        val v = z/CELL-j
        return if (u+v <= 1) y(i,j)*(1-u-v)+y(i+1,j)*u+y(i,j+1)*v
        else y(i+1,j+1)*(u+v-1)+y(i+1,j)*(1-v)+y(i,j+1)*(1-u)
    }

    companion object {
        const val SIDE = 256
        const val CELL = 24f
    }
}
