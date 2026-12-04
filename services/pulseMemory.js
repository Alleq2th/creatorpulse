// Per-user Pulse AI creator memory.
//
// Previously every user shared ONE file (data/pulse_memory.json): one person's
// rules and likes leaked into everyone's chats, anyone could wipe it, and it
// vanished whenever the server restarted. Memory is now keyed by the verified
// Supabase user id and stored in the `pulse_ai_memory` table
// (see docs/sql/pulse_ai_memory.sql).
//
// If that table has not been created yet, memory is kept per user in this
// process only (still isolated per user, but lost on restart) and a warning
// is logged once.
const LIST_KEYS = ["characterTraits", "likes", "dislikes", "keyTopics", "customRules"];
const MAX_ITEMS = 25;
const MAX_ITEM_LEN = 240;
const TABLE = "pulse_ai_memory";

function createPulseMemoryStore(supabase, defaults) {
  const fallback = new Map();
  let tableMissingWarned = false;

  function fresh() {
    // Deep copy: the defaults must never be mutated by one user's turn.
    return normalize(JSON.parse(JSON.stringify(defaults || {})));
  }

  function normalize(mem) {
    const out = { ...(mem || {}) };
    for (const k of LIST_KEYS) {
      const list = Array.isArray(out[k]) ? out[k] : [];
      const seen = new Set();
      out[k] = list
        .map(v => String(v == null ? "" : v).trim().slice(0, MAX_ITEM_LEN))
        .filter(v => v && !seen.has(v.toLowerCase()) && seen.add(v.toLowerCase()))
        .slice(-MAX_ITEMS);
    }
    return out;
  }

  function isMissingTable(error) {
    const code = error && error.code;
    const msg = String((error && error.message) || "");
    return code === "42P01" || code === "PGRST205" || /relation .*pulse_ai_memory.* does not exist|Could not find the table/i.test(msg);
  }

  function warnMissing() {
    if (tableMissingWarned) return;
    tableMissingWarned = true;
    console.warn(`[pulse-ai] table "${TABLE}" not found — memory is per-user but in-process only until docs/sql/pulse_ai_memory.sql is run.`);
  }

  async function get(userId) {
    if (!userId) return fresh();
    if (supabase) {
      try {
        const { data, error } = await supabase.from(TABLE).select("memory").eq("user_id", userId).maybeSingle();
        if (!error) return data && data.memory ? normalize({ ...fresh(), ...data.memory }) : fresh();
        if (isMissingTable(error)) warnMissing();
        else console.warn("[pulse-ai] memory read error:", error.message);
      } catch (e) {
        console.warn("[pulse-ai] memory read error:", e.message);
      }
    }
    return fallback.has(userId) ? normalize(JSON.parse(JSON.stringify(fallback.get(userId)))) : fresh();
  }

  async function save(userId, mem) {
    if (!userId) return normalize(mem);
    const clean = normalize({ ...mem, updatedAt: new Date().toISOString() });
    if (supabase) {
      try {
        const { error } = await supabase.from(TABLE).upsert(
          { user_id: userId, memory: clean, updated_at: clean.updatedAt },
          { onConflict: "user_id" }
        );
        if (!error) return clean;
        if (isMissingTable(error)) warnMissing();
        else console.warn("[pulse-ai] memory save error:", error.message);
      } catch (e) {
        console.warn("[pulse-ai] memory save error:", e.message);
      }
    }
    fallback.set(userId, clean);
    return clean;
  }

  async function reset(userId) {
    if (!userId) return fresh();
    fallback.delete(userId);
    if (supabase) {
      try {
        const { error } = await supabase.from(TABLE).delete().eq("user_id", userId);
        if (error && !isMissingTable(error)) console.warn("[pulse-ai] memory reset error:", error.message);
      } catch (e) {
        console.warn("[pulse-ai] memory reset error:", e.message);
      }
    }
    return fresh();
  }

  return { get, save, reset, fresh, normalize };
}

module.exports = { createPulseMemoryStore, LIST_KEYS, MAX_ITEMS, MAX_ITEM_LEN };
