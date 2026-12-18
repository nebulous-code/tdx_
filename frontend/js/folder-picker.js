/* folder-picker.js — choose a folder by typing part of its path. Used wherever a folder is
   picked: the note drawer, the full note editor, and "parent" in the folder form.

   Closed, it shows the chosen folder's path. Focusing it opens the list: every folder as a tree
   until something is typed, then the matches, each with its parents beside it so two folders with
   the same name can be told apart.

   Keys are the `+ link` picker's: ↓/↑ move, Enter picks, Esc leaves it as it was. Tab picks too,
   and goes on to the next field. The host gives it a KbForm row { type:'input', ref }, which
   calls focus(); picking or Esc blurs, which hands the keyboard back to the host's rows. */

// The matching, kept apart from the component so it can be tested without a browser.
window.FolderSearch = (() => {
  const plain = (s) => String(s || '').normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
  // rows: [{ name, parents }], parents being 'Work/Planning' or ''. Every word typed has to be
  // somewhere in the path, in any order; a slash separates words like a space does. Rows whose own
  // name has more of the words come first, and rows that tie keep the order they came in.
  function match(rows, query) {
    const words = plain(query).split(/[\s/]+/).filter(Boolean);
    if (!words.length) return rows;
    const hits = [];
    for (const row of rows) {
      const name = plain(row.name), path = plain(row.parents) + '/' + name;
      if (words.every((w) => path.includes(w))) hits.push({ row, own: words.filter((w) => name.includes(w)).length });
    }
    return hits.sort((a, b) => b.own - a.own).map((h) => h.row);
  }
  return { match };
})();

window.FolderPicker = {
  props: {
    store: Object,
    modelValue: { type: String, default: null },        // a folder id, or noneValue
    noneValue: { type: String, default: null },         // what "not in a folder" is for this host
    noneLabel: { type: String, default: '— none —' },
    exclude: { type: Object, default: () => new Set() },   // ids that can't be picked
    inputClass: { type: String, default: 'input' },
  },
  emits: ['update:modelValue', 'focus'],
  data() { return { open: false, query: '', sel: 0 }; },
  computed: {
    rows() {
      const none = { id: this.noneValue, name: this.noneLabel, parents: '', depth: 0, glyph: '', color: null };
      const trail = [];   // names of the folders above, by depth
      const rows = this.store.folderTree().map(({ f, depth }) => {
        trail.length = depth;
        const row = { id: f.id, name: f.name, parents: trail.join('/'), depth, glyph: f.glyph, color: f.color };
        trail.push(f.name);
        return row;
      });
      return [none, ...rows.filter((r) => !this.exclude.has(r.id))];
    },
    searching() { return !!this.query.trim(); },
    shown() { return window.FolderSearch.match(this.rows, this.query); },
    current() { return this.rows.find((r) => r.id === this.modelValue) || null; },
    currentPath() { const c = this.current; return !c ? '' : c.parents ? c.parents + '/' + c.name : c.name; },
  },
  watch: {
    query() { this.sel = this.searching ? 0 : this.currentIndex(); this.reveal(); },
  },
  methods: {
    focus() { const el = this.$refs.box; if (el) el.focus(); },   // a host's KbForm row lands here
    currentIndex() { return Math.max(0, this.shown.findIndex((r) => r.id === this.modelValue)); },
    onFocus() {
      this.query = '';
      this.open = true;
      this.sel = this.currentIndex();
      this.reveal();
      this.$emit('focus');
    },
    onBlur() { this.open = false; this.query = ''; },
    choose(row) { if (row && row.id !== this.modelValue) this.$emit('update:modelValue', row.id); },
    pick(row) { this.choose(row); this.$refs.box.blur(); },
    move(d) { this.sel = Math.max(0, Math.min(this.shown.length - 1, this.sel + d)); this.reveal(); },
    reveal() {
      this.$nextTick(() => {
        const el = this.$refs.menu && this.$refs.menu.querySelector('.on');
        if (el) el.scrollIntoView({ block: 'nearest' });
      });
    },
    // Enter and Esc stop here, or the host would save or close as well
    onKey(e) {
      if (e.isComposing) return;
      const row = this.shown[this.sel];
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); this.$refs.box.blur(); }
      else if (e.key === 'ArrowDown') { e.preventDefault(); this.move(1); }
      else if (e.key === 'ArrowUp') { e.preventDefault(); this.move(-1); }
      else if (e.key === 'Enter') { e.preventDefault(); e.stopPropagation(); if (row) this.pick(row); }
      else if (e.key === 'Tab') this.choose(row);
    },
  },
  template: `
  <div class="folder-pick">
    <input ref="box" :class="inputClass" v-model="query" data-testid="folder-picker"
           :placeholder="open ? 'type to search folders' : ''" :title="currentPath" :aria-label="'folder: ' + currentPath"
           autocomplete="off" spellcheck="false" @focus="onFocus" @blur="onBlur" @keydown="onKey">
    <div v-if="!open && current" class="folder-pick-now">
      <span v-if="current.glyph" class="fp-glyph" :style="{ color: store.resolveColor(current.color) }">{{ current.glyph }}</span>
      <span v-if="current.parents" class="fp-up"><bdi>{{ current.parents }}/</bdi></span>
      <span class="fp-name">{{ current.name }}</span>
    </div>
    <div v-if="open" ref="menu" class="ev-link-menu folder-pick-menu" @mousedown.prevent>
      <div v-for="(r,i) in shown" :key="r.id || 'none'" class="ev-link-opt" :class="{ on: i === sel }" data-testid="folder-option"
           :style="searching ? null : { paddingLeft: (8 + r.depth * 14) + 'px' }"
           :title="r.parents ? r.parents + '/' + r.name : r.name" @mousedown.prevent="pick(r)">
        <span v-if="r.glyph" class="fp-glyph" :style="{ color: store.resolveColor(r.color) }">{{ r.glyph }}</span>
        <span class="fp-name">{{ r.name }}</span>
        <span v-if="searching && r.parents" class="fp-up"><bdi>{{ r.parents }}</bdi></span>
      </div>
      <div v-if="!shown.length" class="fp-none mut">no folder matches</div>
    </div>
  </div>`,
};
