package com.amateuristrying.legends

import org.junit.Assert.*
import org.junit.Test
import kotlin.math.*

class FlightTest {
    private val needle = Jet("Needle","",102f,1.28f,.85f,240f,8.6f,emptyList())
    private fun flight(mode: Mode = Mode.SPRINT) = Flight(needle, mode, false, { _,_ -> 0f })

    @Test fun crossingUsesPlaneNotProximity() {
        val gate = Skyline.gates.first()
        val before = gate.center + Vec(0f,0f,-100f)
        val after = gate.center + Vec(0f,0f,100f)
        val offset = Vec(0f,93f,0f)
        assertTrue(gate.crossed(before,after))
        assertFalse(gate.crossed(before+offset,after+offset))
        assertFalse(gate.crossed(before, before+Vec(0f,0f,99f)))
        assertFalse(gate.crossed(gate.center,gate.center))
    }

    @Test fun sprintFlyableOnEveryAirframeAndTerrain() {
        for (ice in listOf(false,true)) {
            val terrain = Terrain(ice)
            for ((speed,turn) in listOf(102f to 1.28f,90f to .90f,118f to 1.08f,124f to 1.16f,128f to 1.32f)) {
                val f = Flight(needle.copy(speed=speed,turn=turn), Mode.SPRINT, ice, terrain::height)
                while (f.seconds < 50 && f.stage == Stage.RUNNING) {
                    val delta = f.gate!!.center - f.pilot.position
                    val steer = wrap(delta.heading()-f.pilot.yaw)*2.3f
                    f.advance(Flight.STEP, Control(steer,delta.elevation()/.85f))
                }
                assertEquals(Result.FINISH,f.result)
                assertEquals(10,f.splits.size)
                assertTrue(f.splits.zipWithNext().all { it.first < it.second })
                assertEquals(f.seconds,f.splits.last())
            }
        }
    }

    @Test fun sameFlightAtDifferentDisplayRates() {
        fun at(hz: Int) = flight().apply { repeat(hz*2) { advance(1.0/hz,Control(.25f,.3f,true)) } }
        assertEquals(at(60).pilot,at(120).pilot)
        assertEquals(at(30).pilot,at(90).pilot)
    }

    @Test fun pauseFreezesAndNextFrameIsBounded() {
        val f = flight()
        f.pause()
        f.advance(120.0,Control(boost=true))
        assertEquals(0f,f.seconds,0f)
        f.resume()
        f.advance(5.0,Control())
        assertEquals(.1f,f.seconds,.0001f)
    }

    @Test fun brakeOverridesBoostAndFuelIsFinite() {
        val f = flight()
        repeat(120) { f.advance(Flight.STEP,Control(boost=true,brake=true)) }
        assertEquals(0f,f.thrust,0f)
        assertTrue(f.speed < needle.speed)
        assertTrue(f.fuel < needle.fuel)
        val free = flight(Mode.FREE)
        repeat(80) { free.advance(.1,Control(boost=true)) }
        assertTrue(free.speed > needle.speed)
        assertEquals(needle.fuel,free.fuel,0f)
    }

    @Test fun collisionAndResultsAreTerminal() {
        val f = Flight(needle,Mode.FREE,false,{ _,_ -> 540f })
        f.advance(.1,Control())
        assertEquals(Result.TERRAIN,f.result)
        f.resume()
        assertEquals(Stage.RESULTS,f.stage)
    }

    @Test fun arcadeDuelAndWaveContinueDifferently() {
        for (mode in listOf(Mode.DUEL,Mode.WAVES)) {
            val f = flight(mode)
            while (f.score == 0 && f.seconds < 10 && f.stage == Stage.RUNNING) {
                val delta = f.rival.position - f.pilot.position
                f.advance(1.0/60, Control(wrap(delta.heading()-f.pilot.yaw)*3,
                    delta.elevation()/.85f, pulse=true))
            }
            assertEquals(1,f.score)
            if (mode == Mode.DUEL) assertEquals(Result.WON,f.result)
            else assertEquals(Stage.RUNNING,f.stage)
        }
    }

    @Test fun terrainWrapsWithoutASeamAndUsesMeshHeight() {
        val t = Terrain(false)
        for (i in -10..10) {
            val x = i*24f
            assertEquals(t.height(x,0f), t.height(x+6144f,0f),.001f)
            assertEquals(t.height(x+12,12f),(t.height(x+24,0f)+t.height(x,24f))/2,.001f)
        }
    }
}
