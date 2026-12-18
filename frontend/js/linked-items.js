/* linked-items.js — D2 2d slice 5: one shared cross-link UI for the task / event /
   note detail views. Shows every link touching the entity as a chip (type + title),
   click → opens the right entity type, and a "+ link" picker that links any other
   task, event or note. App-asserted links carry an unlink ✕; links derived from a
   note's [[wikilink]] (source:'content') show a ↟ marker instead — edit the note to
   change those. Replaces the per-view minimal pickers. Props: store, type, id. */

window.LinkedItems = {
  // kbFocus = which chip the HOST's keyboard cursor is on (-1 = not on the links row). The links
  // row lives in the host's kbRows() (that's where KbForm is), but the chips render here — so the
  // host tells us which one is focused, and we tell the host what we've loaded (audit n.13).
  // addFocus = the host's cursor is on its 'addlink' row (so the picker shows the kfocus ring).
  props: {
    store: Object, type: String, id: String,
    kbFocus: { type: Number, default: -1 },
    addFocus: { type: Boolean, default: false },
  },
  // 'links' is NOT decoration: $refs is not reactive, so a host's kbRows() reading
  // $refs.links.links would run before we mount, see undefined, emit ZERO nav rows, and — having
  // registered no dependency — never recompute. Emitting into host state is what makes it work.
  emits: ['links', 'pick'],
  data() { return { links: [], query: '', events: [], notes: [], sel: 0 }; },
  computed: {
    candidates() {
      const q = this.query.trim().toLowerCase();
      if (!q) return [];
      const skip = new Set([this.id, ...this.links.map((l) => l.other.id)]);
      const LIMIT = 8;
      const matches = (type, items) => this.store.matchItems(items.filter((x) => !skip.has(x.id)), q, LIMIT)
        .map(({ id, title, readableId }) => ({ type, id, title, readableId }));
      const lists = [matches('task', this.store.tasks.filter((t) => !t.archived)),
        matches('event', this.events), matches('note', this.notes)];
      // The types take turns for the places, so a pile of matching tasks can't hide every event and note.
      const room = lists.map(() => 0);
      for (let left = LIMIT, more = true; more;) {
        more = false;
        lists.forEach((l, i) => { if (left && room[i] < l.length) { room[i]++; left--; more = true; } });
      }
      const out = lists.flatMap((l, i) => l.slice(0, room[i]));
      const id = this.store.asItemId(q), isIt = (c) => !!id && c.readableId === id;   // an exact id leads
      return [...out.filter(isIt), ...out.filter((c) => !isIt(c))];
    },
  },
  watch: {
    id() { this.load(); },
    query() { this.sel = 0; },   // a new filter starts at the top of the results
  },
  mounted() { this.load(); },
  methods: {
    async load() {
      this.links = this.type && this.id ? await this.store.fetchLinks(this.type, this.id) : [];
      this.$emit('links', this.links);   // → the host's reactive copy, which its kbRows() reads
    },
    // pull the picker's candidate lists when the user opens the picker (refreshed each
    // focus so newly-created events/notes show up without a reload)
    ensureSources() {
      this.store.fetchEventList().then((e) => { this.events = e; });
      this.store.fetchNotes().then((n) => { this.notes = n; });
    },
    open(l) {
      const o = l.other;
      if (o.type === 'task') { this.store.selectTask(o.id); }
      else if (o.type === 'event') { this.store.openEvent(o.id); }
      else if (o.type === 'note') { this.store.openNoteDrawer(o.id); }   // peek in place (§4.3)
    },
    async pick(c) {
      if (await this.store.createLink({ type: this.type, id: this.id }, { type: c.type, id: c.id })) {
        this.query = '';
        await this.load();
      }
    },
    async unlink(l) { if (await this.store.deleteLink(l.id)) await this.load(); },
    // The candidate list used to be mouse-only: you could focus the picker and type a filter, but
    // there was no way to CHOOSE a result without clicking. Same model as the `[[` menu in the
    // notes editor: ↓/↑ move, Enter/Tab pick, Esc leaves. (n.13 follow-up)
    onPickerKey(e) {
      const n = this.candidates.length;
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); this.blur(); return; }
      if (!n) return;
      if (e.key === 'ArrowDown') { e.preventDefault(); this.sel = Math.min(n - 1, this.sel + 1); return; }
      if (e.key === 'ArrowUp')   { e.preventDefault(); this.sel = Math.max(0, this.sel - 1); return; }
      if (e.key === 'Enter' || e.key === 'Tab') {
        e.preventDefault(); e.stopPropagation();   // .stop: don't let the host's KbForm also submit
        this.pick(this.candidates[this.sel]);
      }
    },
    // public — a host's KbForm `i`/space on its "links" row lands here (mirrors md-field.focus())
    focus() { const el = this.$refs.add; if (el && el.focus) el.focus(); },
    // Esc out of the picker → back to the host's ladder. Must live on the field: the app's global
    // onKey returns at its typing gate before routing to the host, so the key never reaches KbForm.
    blur() { this.query = ''; const el = this.$refs.add; if (el && el.blur) el.blur(); },
  },
  template: `
  <div class="linkbox">
    <div class="linkbox-h mut">links</div>
    <div class="link-chips">
      <span v-for="(l,i) in links" :key="l.id" class="link-chip" :class="{ kfocus: i === kbFocus }"
            @click="$emit('pick', i)" :title="l.other.type + ': ' + l.other.title">
        <span class="lc-type mut">{{ l.other.type }}</span>{{ l.other.title }}
        <span v-if="l.source==='app'" class="lc-x" @click.stop="unlink(l)" title="unlink">✕</span>
        <span v-else class="lc-src mut" title="from a note’s [[link]] — edit the note to change">↟</span>
      </span>
      <span v-if="!links.length" class="mut lc-empty">none yet</span>
    </div>
    <div class="link-add">
      <input ref="add" v-model="query" class="ti" :class="{ kfocus: addFocus }" @focus="ensureSources"
             @keydown="onPickerKey" placeholder="＋ link a task / event / note…">
      <div v-if="candidates.length" class="ev-link-menu">
        <div v-for="(c,i) in candidates" :key="c.type + c.id" class="ev-link-opt" :class="{ on: i === sel }"
             @mousedown.prevent="pick(c)" :title="c.title"><span class="lc-type mut">{{ c.type }}</span>{{ c.title }}</div>
      </div>
    </div>
  </div>`,
};
