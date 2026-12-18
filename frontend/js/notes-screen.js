/* notes-screen.js — the notes vault settings overlay (docs/VAULT_VERSION_CONTROL.md),
   opened from the account screen's "notes" row. Two sections: an ARCHIVE review (soft-deleted
   notes — Restore, or Delete permanently with a type-the-name confirm) and the user's IGNORE
   RULES (docs/IGNORE_RULES.md: what tdx leaves alone, with a dry-run Preview, plus the server's
   history size cap for an admin). Same KbForm keyboard model as backup-screen.js: j/k move rows,
   Enter/space activates, i edits an input, Esc closes. On an archive row, Enter restores and `x`
   permanently deletes. */
window.NotesScreen = {
  props: ['store'],
  emits: ['close'],
  mixins: [window.KbForm],
  data() {
    return {
      ready: false,
      archived: [],
      hiddenNotes: 0,          // archived notes whose files are still there, hidden by the rules
      globsText: '',           // newline-separated globs, edited as text
      maxKb: '',               // size threshold in KB ('' = none)
      init: { globsText: '', maxKb: '' },
      preview: null,           // { notes, folders, rules, paths, truncated } or null
      previewing: false,
      busy: false,
      kbAutofocus: false,
    };
  },
  async created() { await this.load(); },
  computed: {
    isAdmin() { return !!(this.store.currentUser && this.store.currentUser.is_admin); },
    dirty() { return this.ready && (this.globsText !== this.init.globsText || String(this.maxKb) !== String(this.init.maxKb)); },
    globs() { return this.globsText.split('\n').filter((g) => g.trim()); },
    // the size cap is the server's, so only an admin sends it; left out, it stays as it is
    rulesPayload() {
      if (!this.isAdmin) return { globs: this.globs };
      const kb = Number(this.maxKb);
      return { globs: this.globs, maxBytes: this.maxKb !== '' && kb > 0 ? Math.round(kb * 1024) : null };
    },
  },
  template: `
  <div class="overlay" @click.self="kbAttemptClose">
    <div class="modal account-modal" style="max-width:560px;width:92vw;display:flex;flex-direction:column;max-height:84vh;">
      <div class="modal-head" style="display:flex;align-items:center;flex:0 0 auto;">
        <span style="flex:1;">notes vault</span>
        <span class="acct-x" @click="kbAttemptClose" title="close (esc)">✕</span>
      </div>
      <div class="modal-body" style="flex:1 1 auto;overflow-y:auto;">

        <div class="acct-sep">archive <span class="mut">({{ archived.length }})</span></div>
        <div class="acct-hint mut">deleted notes are recoverable from history. Restore brings one back; delete permanently scrubs every version — irreversible.</div>
        <div v-if="!ready" class="mut" style="padding:4px 0;">loading…</div>
        <div v-else-if="!archived.length" class="mut" style="padding:4px 0;">nothing archived.</div>
        <div v-if="ready && hiddenNotes" class="mut" style="padding:4px 0;">{{ countText(hiddenNotes, 'note') }} {{ hiddenNotes === 1 ? 'is' : 'are' }} hidden by the ignore rules below.</div>
        <div class="notes-settings-list">
          <div v-for="a in archived" :key="a.id" class="arch-row">
            <span class="arch-title">{{ a.title || '(untitled)' }}</span>
            <span v-if="a.readableId" class="arch-rid">{{ a.readableId }}</span>
            <button class="btn" :class="kbCls('arch:'+a.id+':restore')" @click="restore(a)">restore</button>
            <button class="btn danger" :class="kbCls('arch:'+a.id+':del')" @click="permanentDelete(a)">delete permanently</button>
          </div>
        </div>

        <div class="acct-sep">ignore rules</div>
        <div class="acct-hint mut">tdx leaves anything matching these alone: not shown, not scanned, not kept in history. Your files aren't touched. One <code>.gitignore</code> pattern per line; a leading <code>/</code> starts from the top of your notes.</div>
        <div class="acct-row" :class="kbCls('globs')" @click="$refs.globs.focus()" style="align-items:flex-start;">
          <span class="acct-label">patterns</span>
          <textarea ref="globs" v-model="globsText" rows="4" spellcheck="false" autocapitalize="off" :disabled="!ready"
                    placeholder="one per line — e.g.  *.scriv/  ·  /Projects/Books/**/Cover/" style="flex:1;resize:vertical;"
                    @focus="kbFocusRow('globs')"></textarea>
        </div>
        <div class="acct-row">
          <span class="acct-label"></span>
          <button class="btn" :class="kbCls('preview')" :disabled="previewing" @click="doPreview">{{ previewing ? '…' : 'preview' }}</button>
        </div>
        <div v-if="preview" class="ignore-preview">
          <div class="mut">{{ effectText(preview) }}</div>
          <div v-for="(r, i) in preview.rules" :key="i" class="ignore-rule">
            <span class="ignore-pattern">{{ r.pattern }}</span>
            <span :class="r.matches ? 'mut' : 'rd'">{{ r.matches ? 'matches ' + r.matches : 'matches nothing' }}</span>
          </div>
          <div v-if="preview.paths.length" class="ignore-paths">
            <div v-for="p in preview.paths" :key="p">{{ p }}</div>
            <div v-if="preview.truncated" class="mut">… more (showing first 500)</div>
          </div>
        </div>
        <template v-if="isAdmin">
          <div class="acct-row" :class="kbCls('maxBytes')" @click="$refs.maxBytes.focus()">
            <span class="acct-label">history size cap (KB)</span>
            <input ref="maxBytes" type="number" min="0" class="input" style="flex:1;" v-model="maxKb"
                   placeholder="blank = no cap" @focus="kbFocusRow('maxBytes')" />
          </div>
          <div class="acct-hint mut">only affects history: larger files still show in tdx. One setting for every user.</div>
        </template>
      </div>
      <div class="modal-foot" style="flex:0 0 auto;justify-content:flex-end;">
        <button class="btn primary" :class="kbCls('save')" :disabled="busy" @click="saveRules">{{ busy ? '…' : 'save rules ↵' }}</button>
      </div>
    </div>
  </div>
  `,
  methods: {
    kbRows() {
      const rows = [];
      // restore + delete-permanently are separate nav stops on the same visual line
      // (like cancel/save in the note drawer), so j/k lands on each button individually.
      this.archived.forEach((a) => {
        rows.push({ id: 'arch:' + a.id + ':restore', type: 'button', activate: () => this.restore(a) });
        rows.push({ id: 'arch:' + a.id + ':del', type: 'button', activate: () => this.permanentDelete(a) });
      });
      rows.push({ id: 'globs', type: 'input', ref: 'globs' });
      rows.push({ id: 'preview', type: 'button', activate: () => this.doPreview() });
      if (this.isAdmin) rows.push({ id: 'maxBytes', type: 'input', ref: 'maxBytes' });
      rows.push({ id: 'save', type: 'button', activate: () => this.saveRules() });
      return rows;
    },
    kbSubmit() { this.saveRules(); },
    kbDirty() { return this.dirty; },
    // `x` on an archive row = permanently delete it (Enter = restore, from kbRows.activate)
    kbDelegate(e) {
      if (e.key !== 'x' && e.key !== 'X') return false;
      const cur = this.kbCur && this.kbCur();
      if (cur && typeof cur.id === 'string' && cur.id.indexOf('arch:') === 0) {
        const id = cur.id.slice('arch:'.length).replace(/:(restore|del)$/, '');
        const a = this.archived.find((x) => x.id === id);
        if (a) { e.preventDefault(); this.permanentDelete(a); return true; }
      }
      return false;
    },
    countText(n, word) { return n + ' ' + word + (n === 1 ? '' : 's'); },
    // what saving would do to what tdx shows, for the preview and the confirm
    effectText(p) {
      const parts = [];
      if (p.notes) parts.push(this.countText(p.notes, 'note'));
      if (p.folders) parts.push(this.countText(p.folders, 'folder'));
      return parts.length ? 'these rules will hide ' + parts.join(' and ') + ' from tdx.'
        : 'these rules hide nothing tdx shows now.';
    },
    applyRules(r) {
      this.globsText = (r.globs || []).join('\n');
      this.maxKb = r.maxBytes ? String(Math.round(r.maxBytes / 1024)) : '';
      this.init = { globsText: this.globsText, maxKb: this.maxKb };
      this.hiddenNotes = r.hiddenNotes || 0;
    },
    async load() {
      this.archived = await this.store.fetchArchived();
      this.applyRules(await this.store.getIgnoreRules());
      this.ready = true;
      // rebuild the keyboard ladder now that the archive rows exist — kbInit ran on mount,
      // before this async fetch resolved, so without this the rows never enter the nav order.
      this.$nextTick(() => this.kbInit());
    },
    async reloadArchive() { this.archived = await this.store.fetchArchived(); this.$nextTick(() => this.kbInit()); },
    async restore(a) {
      const note = await this.store.unarchiveNote(a.id);
      if (note) { this.store.toast('↩ restored "' + (a.title || 'note') + '"'); await this.reloadArchive(); }
    },
    async permanentDelete(a) {
      // include the immediate parent folder in the type-to-confirm target so same-named
      // notes in different folders (scratch/draft vs platform/draft) can't be confused.
      const parts = String(a.path || '').split('/').filter(Boolean);
      const folder = parts.length >= 2 ? parts[parts.length - 2] : '';
      const name = a.title || '';
      const target = folder ? folder + '/' + name : name;
      if (!(await this.store.askConfirmTyped(target))) return;
      const ok = await this.store.permanentDeleteNote(a.id);
      if (ok) { this.store.toast('deleted "' + (name || 'note') + '" permanently'); await this.reloadArchive(); }
    },
    async doPreview() {
      if (this.previewing) return null;
      this.previewing = true;
      try { this.preview = await this.store.previewIgnoreRules({ globs: this.globs }); return this.preview; }
      finally { this.previewing = false; }
    },
    async saveRules() {
      if (this.busy) return;
      this.busy = true;
      try {
        // a rule such as *.md would empty tdx, so say what goes before it does (docs/IGNORE_RULES.md)
        const effect = await this.doPreview();
        if (!effect) return;
        if (effect.notes) {
          const parts = [this.countText(effect.notes, 'note')];
          if (effect.folders) parts.push(this.countText(effect.folders, 'folder'));
          if (!(await this.store.askConfirm('These rules will hide ' + parts.join(' and ') + ' from tdx. Your files aren\'t touched. Save?'))) return;
        }
        const saved = await this.store.saveIgnoreRules(this.rulesPayload);
        if (saved) {
          this.applyRules(saved);
          this.store.toast('✓ ignore rules saved');
          await this.store.syncNotes();   // the notes list and sidebar, as the rules left them
          await this.reloadArchive();
          this.preview = await this.store.previewIgnoreRules({ globs: this.globs });
        }
      } finally { this.busy = false; }
    },
  },
};
