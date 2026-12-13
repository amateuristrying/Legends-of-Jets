package com.amateuristrying.legends

import kotlin.math.*

/** Independent of Android. World units are metres, +Z is north and +Y is up. */
data class Vec(val x: Float, val y: Float, val z: Float) {
    operator fun plus(b: Vec) = Vec(x+b.x, y+b.y, z+b.z)
    operator fun minus(b: Vec) = Vec(x-b.x, y-b.y, z-b.z)
    operator fun times(s: Float) = Vec(x*s, y*s, z*s)
    infix fun dot(b: Vec) = x*b.x + y*b.y + z*b.z
    fun length() = sqrt(this dot this)
    fun heading() = atan2(x,z)
    fun elevation() = atan2(y,hypot(x,z))
}

fun forward(yaw: Float, pitch: Float) = Vec(sin(yaw)*cos(pitch), sin(pitch), cos(yaw)*cos(pitch))
fun wrap(angle: Float) = atan2(sin(angle), cos(angle))

data class Finish(val name: String, val paint: Vec, val accent: Vec)
data class Jet(val name: String, val role: String, val speed: Float, val turn: Float,
               val size: Float, val fuel: Float, val span: Float, val finishes: List<Finish>)

enum class Mode(val title: String) {
    SPRINT("Skyline Sprint"), DUEL("Sky Duel"), WAVES("Survival"), FREE("Free Flight")
}
enum class Stage { HANGAR, RUNNING, PAUSED, RESULTS }
enum class Result(val label: String) {
    FINISH("Course complete"), WON("Duel won"), LOST("Out of shields"),
    TIME("Time expired"), TERRAIN("Terrain impact"), FUEL("Out of fuel")
}
enum class Cue { START, GATE, HIT, HURT, WAVE, WIN, LOSS }

data class Control(val turn: Float = 0f, val pitch: Float = 0f,
                   val boost: Boolean = false, val brake: Boolean = false, val pulse: Boolean = false)

data class Gate(val center: Vec, val radius: Float, val yaw: Float) {
    private val normal = forward(yaw, 0f)

    // Sweep the complete step, not just its endpoint. Works in both directions.
    fun crossed(before: Vec, after: Vec): Boolean {
        val a = (before - center) dot normal
        val b = (after - center) dot normal
        if (a*b > 0 || a == b) return false
        val hit = before + (after-before)*(a/(a-b)) - center
        return (hit dot hit) <= radius*radius
    }
}

object Skyline {
    val start = Vec(-620f,540f,-1640f)
    private val points = listOf(
        Vec(-620f,540f,-1340f), Vec(-620f,540f,-1030f), Vec(-490f,565f,-710f),
        Vec(-290f,630f,-420f), Vec(-100f,665f,-100f), Vec(165f,600f,190f),
        Vec(260f,525f,510f), Vec(130f,490f,810f), Vec(-120f,530f,1070f),
        Vec(-200f,590f,1390f)
    )
    val gates = points.mapIndexed { i, point ->
        val path = points[min(i+1,points.lastIndex)] - points[max(0,i-1)]
        Gate(point, if (i < 4) 92f else 78f, path.heading())
    }
}

data class Pose(val position: Vec, val yaw: Float = 0f, val pitch: Float = 0f, val bank: Float = 0f) {
    val front get() = forward(yaw, pitch)
}

/** Fixed-step simulation. Only the UI thread mutates the current round. */
class Flight(val jet: Jet, val mode: Mode, val ice: Boolean,
             private val ground: (Float,Float) -> Float, private val cue: (Cue) -> Unit = {}) {
    var stage = Stage.RUNNING
        private set
    var result: Result? = null
        private set
    var pilot = Pose(Skyline.start)
        private set
    var speed = jet.speed
        private set
    var thrust = 0f
        private set
    var fuel = jet.fuel
        private set
    var seconds = 0f
        private set
    val splits = mutableListOf<Float>()
    val gate get() = Skyline.gates.getOrNull(splits.size)
    val combat get() = mode == Mode.DUEL || mode == Mode.WAVES
    var rival = Pose(pilot.position + Vec(0f,0f,225f))
        private set
    var shields = 100
        private set
    var rivalHealth = 100
        private set
    var score = 0
        private set
    var flash = 0f
        private set
    var damage = 0f
        private set
    private var cooldown = 0f
    private var danger = 0f
    private var waveTime = 0f
    private var remainder = 0.0
    val objective get() = when (mode) {
        Mode.SPRINT -> gate?.center
        Mode.FREE -> null
        else -> rival.position
    }
    val aligned get(): Boolean {
        val delta = rival.position - pilot.position
        val distance = delta.length()
        return distance < 620 && (pilot.front dot delta) > distance * .971f && visible(delta)
    }

    private fun visible(delta: Vec): Boolean {
        for (step in 1..12) {
            val p = pilot.position + delta*(step/13f)
            if (ground(p.x,p.z) > p.y) return false
        }
        return true
    }

    fun pause() {
        if (stage == Stage.RUNNING) stage = Stage.PAUSED
    }

    fun resume() {
        if (stage == Stage.PAUSED) stage = Stage.RUNNING
    }

    private fun finish(why: Result) {
        result = why
        stage = Stage.RESULTS
        cue(if (why == Result.WON || why == Result.FINISH) Cue.WIN else Cue.LOSS)
    }

    fun advance(elapsed: Double, input: Control) {
        if (stage != Stage.RUNNING) return
        remainder += elapsed.coerceIn(0.0, .1)
        while (remainder + 1e-10 >= STEP && stage == Stage.RUNNING) {
            step(input, STEP.toFloat())
            remainder -= STEP
        }
    }

    private fun step(input: Control, dt: Float) {
        fun ease(from: Float, to: Float, rate: Float) = from + (to-from)*(1f-exp(-rate*dt))
        val boost = input.boost && !input.brake
        thrust = ease(thrust, if (boost) 1f else 0f, 4.7f)
        val scale = if (input.brake) .63f else 1f+thrust*.8f
        speed = ease(speed, jet.speed*scale, 3.4f)
        val bank = ease(pilot.bank, -.85f*input.turn.coerceIn(-1f,1f), 6f)
        val pitch = ease(pilot.pitch, .85f*input.pitch.coerceIn(-1f,1f), 5.4f)
        val yaw = wrap(pilot.yaw - bank*jet.turn*dt)
        val old = pilot.position
        val next = old + forward(yaw,pitch)*(speed*dt)
        pilot = Pose(next.copy(y = min(920f,next.y)),yaw,pitch,bank)
        seconds += dt
        if (pilot.position.y <= ground(next.x,next.z)+4) return finish(Result.TERRAIN)
        if (mode != Mode.FREE) {
            fuel = max(0f, fuel - dt * scale.coerceAtLeast(.65f) *
                (1f + thrust*1.1f + max(pitch,0f)*.6f + abs(bank)*.3f))
            if (fuel <= 0) return finish(Result.FUEL)
        }
        flash = max(0f,flash-dt)
        damage = max(0f,damage-dt)
        if (mode == Mode.SPRINT && gate?.crossed(old,pilot.position) == true) {
            splits.add(seconds)
            if (gate == null) return finish(Result.FINISH)
            cue(Cue.GATE)
        }
        if (combat) updateRival(input,dt)
    }

    // An arcade tagging match. A single held button sends pulses inside the green reticle.
    private fun updateRival(control: Control, dt: Float) {
        waveTime += dt
        cooldown -= dt
        danger -= dt
        val toPlayer = pilot.position - rival.position
        val distance = toPlayer.length()
        val weave = sin(waveTime * 1.25f)
        val target = if (distance > 470f) toPlayer.heading()+.32f*weave
            else rival.yaw + weave*.24f + if (waveTime > 3) .17f else 0f
        val yaw = wrap(rival.yaw + wrap(target-rival.yaw).coerceIn(-dt,dt))
        val ahead = rival.position + forward(yaw,0f)*130f
        val altitude = max(ground(ahead.x,ahead.z)+130f, pilot.position.y + 55f*weave)
        val pitch = ((altitude-rival.position.y)*.005f).coerceIn(-.56f,.56f)
        val pos = rival.position + forward(yaw,pitch)*(dt*jet.speed*(.82f + min(score,6)*.027f))
        rival = Pose(pos.copy(y=max(pos.y,ground(pos.x,pos.z)+42f)),yaw,pitch,-.49f*weave)
        if (control.pulse && cooldown <= 0f) {
            cooldown = .22f
            flash = .11f
            if (aligned) {
                rivalHealth -= 10
                cue(Cue.HIT)
                if (rivalHealth <= 0) {
                    score++
                    if (mode == Mode.DUEL) return finish(Result.WON)
                    cue(Cue.WAVE)
                    rivalHealth = 100
                    waveTime = 0f
                    shields = min(100,shields+20)
                    fuel = min(jet.fuel,fuel+30)
                    rival = Pose(pilot.position + forward(pilot.yaw+.62f,0f)*330f,pilot.yaw)
                    return
                }
            }
        }
        if (danger <= 0 && waveTime > 4 && distance < 450f &&
            (rival.front dot toPlayer) > distance*.88f && visible(toPlayer * -1f)) {
            shields = max(0, shields-10-min(score,8))
            damage = .35f
            danger = 1.6f
            if (shields == 0) return finish(Result.LOST)
            cue(Cue.HURT)
        }
        if (mode == Mode.DUEL && seconds >= 90f) finish(Result.TIME)
    }

    companion object { const val STEP = 1.0 / 120.0 }
}
