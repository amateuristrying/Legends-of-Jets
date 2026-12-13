package com.amateuristrying.legends

import android.media.AudioAttributes
import android.media.AudioFormat
import android.media.AudioTrack
import android.util.Log
import java.util.concurrent.atomic.AtomicReference
import kotlin.concurrent.thread
import kotlin.math.*

/** One bounded PCM stream for engine, wind and short UI tones. No sample downloads. */
class FlightAudio {
    @Volatile var jetSpeed = 0f
    private val next = AtomicReference<Cue?>(null)
    private var worker: Thread? = null

    fun cue(event: Cue) { next.set(event) }

    fun enable(enabled: Boolean) {
        if (!enabled) {
            worker?.interrupt()
            worker = null
            next.set(null)
        } else if (worker == null) {
            worker = thread(name="Flight audio") {
                try { play() }
                catch (e: RuntimeException) { Log.w("FlightAudio","Audio unavailable",e) }
            }
        }
    }

    private fun play() {
        val rate = 24000
        val channel = AudioFormat.CHANNEL_OUT_MONO
        val encoding = AudioFormat.ENCODING_PCM_16BIT
        val track = AudioTrack.Builder()
            .setAudioAttributes(AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_GAME).build())
            .setAudioFormat(AudioFormat.Builder().setEncoding(encoding).setChannelMask(channel)
                .setSampleRate(rate).build())
            .setBufferSizeInBytes(max(2048,AudioTrack.getMinBufferSize(rate,channel,encoding)))
            .build()
        try {
            val block = ShortArray(384)
            var tone = 0.0
            var age = 1.0
            var phase = 0.0
            var filtered = 0.0
            var spin = 0.0
            var noise = 56
            track.play()
            while (!Thread.currentThread().isInterrupted) {
                next.getAndSet(null)?.let {
                    age = 0.0
                    tone = when (it) {
                        Cue.START -> 320.0
                        Cue.GATE -> 690.0
                        Cue.HIT -> 520.0
                        Cue.HURT -> 99.0
                        Cue.WAVE, Cue.WIN -> 880.0
                        Cue.LOSS -> 146.0
                    }
                }
                val target = jetSpeed.toDouble()
                for (i in block.indices) {
                    spin += (target-spin)*.001
                    phase += 2*PI*(42+spin*39)/rate
                    noise = noise*1664525+1013904223
                    filtered += (noise/2147483648.0-filtered)*.16
                    val motor = (sin(phase)*.55 + sin(phase*6.05)*.19 + filtered*2.1)*spin
                    val ping = if (age < .56) sin(2*PI*tone*age)*(1+.32*sin(PI*tone*age))*exp(-age*10) else 0.0
                    block[i] = (motor*1520+ping*5400).toInt().toShort()
                    age += 1.0/rate
                }
                if (track.write(block,0,block.size) < 0) break
            }
        } finally {
            track.release()
        }
    }
}
