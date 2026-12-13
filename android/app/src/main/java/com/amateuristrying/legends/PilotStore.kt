package com.amateuristrying.legends

import android.content.Context
import org.json.JSONArray

class PilotStore(context: Context) {
    private val prefs = context.getSharedPreferences("pilot",Context.MODE_PRIVATE)
    val fleet: List<Jet>
    var type = prefs.getInt("type",0)
        private set
    var mode = Mode.entries.getOrNull(prefs.getInt("mode",0)) ?: Mode.SPRINT
    var ice = prefs.getBoolean("ice",false)
    var sound = prefs.getBoolean("sound",true)
    var cockpit = prefs.getBoolean("cockpit",false)
    var invert = prefs.getBoolean("invert",false)
    private val paint: IntArray
    val finish get() = paint[type]
    val jet get() = fleet[type]
    val splits get() = prefs.getString(if (ice) "frost" else "ember",null)?.split(',')?.mapNotNull { it.toFloatOrNull() }.orEmpty()
    val record get() = prefs.getInt("waves",0)
    val wins get() = prefs.getInt("wins",0)

    init {
        val entries = JSONArray(context.assets.open("fleet.json").bufferedReader().use { it.readText() })
        fun vec(a: JSONArray) = Vec(a.getDouble(0).toFloat(),a.getDouble(1).toFloat(),a.getDouble(2).toFloat())
        fleet = List(entries.length()) { index ->
            val p = entries.getJSONObject(index)
            val paints = p.getJSONArray("finishes")
            Jet(p.getString("name"),p.getString("role"),p.getDouble("speed").toFloat(),
                p.getDouble("turn").toFloat(),p.getDouble("size").toFloat(),
                p.getDouble("fuel").toFloat(),p.getDouble("span").toFloat(),
                List(paints.length()) { n ->
                    val f = paints.getJSONObject(n)
                    Finish(f.getString("name"), vec(f.getJSONArray("color")),vec(f.getJSONArray("accent")))
                })
        }
        type = type.coerceIn(fleet.indices)
        paint = IntArray(fleet.size) { prefs.getInt("paint$it",0).coerceIn(fleet[it].finishes.indices) }
    }

    fun cycle(direction: Int) { type = (type+direction+fleet.size)%fleet.size }
    fun repaint(index: Int) { paint[type] = index }
    fun save() {
        val edit = prefs.edit().putInt("type",type).putInt("mode",mode.ordinal)
            .putBoolean("sound",sound).putBoolean("invert",invert)
            .putBoolean("ice",ice).putBoolean("cockpit",cockpit)
        paint.forEachIndexed { i,n -> edit.putInt("paint$i",n) }
        edit.apply()
    }

    fun record(flight: Flight) {
        val edit = prefs.edit()
        if (flight.result == Result.FINISH && flight.seconds < (splits.lastOrNull() ?: Float.MAX_VALUE))
            edit.putString(if (flight.ice) "frost" else "ember",flight.splits.joinToString(","))
        if (flight.result == Result.WON) edit.putInt("wins",wins+1)
        if (flight.mode == Mode.WAVES && flight.score > record) edit.putInt("waves",flight.score)
        edit.apply()
    }
}
