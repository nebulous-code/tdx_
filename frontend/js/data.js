/* ============================================================
   data.js  —  reactive store + sample data.  window.store
   ============================================================ */
(function () {
  const { reactive, computed } = Vue;
  const T = Rec.ymd; // ymd formatter
  const todayD = Rec.startOfDay(new Date());
  const d = (off) => T(Rec.addDays(todayD, off));
  // Global UUID ids (the server is authoritative-by-acceptance: it stores the id
  // the client supplies on create). crypto.randomUUID needs a secure context
  // (https/localhost) — on a plain-HTTP LAN IP it's undefined, so fall back to a
  // v4 built from crypto.getRandomValues, which works everywhere.
  function uuidv4(){
    const b = crypto.getRandomValues(new Uint8Array(16));
    b[6] = (b[6] & 0x0f) | 0x40; b[8] = (b[8] & 0x3f) | 0x80;
    const h = [...b].map(x => x.toString(16).padStart(2,'0'));
    return h.slice(0,4).join('')+'-'+h.slice(4,6).join('')+'-'+h.slice(6,8).join('')+'-'+h.slice(8,10).join('')+'-'+h.slice(10,16).join('');
  }
  const uid = () => (crypto.randomUUID ? crypto.randomUUID() : uuidv4());

  // ---- category color palette (flat, single color) ----
  const COLORS = [
    '#ffb000', // amber
    '#46d369', // green
    '#3fd7d7', // cyan
    '#5b8cff', // blue
    '#c78bff', // violet
    '#ff6fae', // pink
    '#ff5c5c', // red
    '#ff9f43', // orange
    '#b6c948', // lime
    '#8a93a6', // slate
  ];
  // ASCII / unicode glyph icons (monospace-safe). The list lives in glyphs.js — it's the SOURCE
  // OF TRUTH the server validates against (an off-list glyph is a 400), and a parity test keeps
  // the two in step. Don't inline a literal here again.
  const GLYPHS = window.GLYPHS;

  const labels = [
    { id:'l_urgent',  name:'urgent' },
    { id:'l_quick',   name:'quick' },
    { id:'l_blocked', name:'blocked' },
    { id:'l_deep',    name:'deep-work' },
    { id:'l_errand',  name:'errand' },
    { id:'l_bug',     name:'bug' },
    { id:'l_idea',    name:'idea' },
    { id:'l_waiting', name:'waiting' },
  ];

  const projects = [
    { id:'p_dev',    parentId:null,    name:'dev',          color:'#46d369', glyph:'λ',  collapsed:false },
    { id:'p_tdx',    parentId:'p_dev', name:'tdx-app',      color:'#3fd7d7', glyph:'◈',  collapsed:false },
    { id:'p_infra',  parentId:'p_dev', name:'infra',        color:'#5b8cff', glyph:'⊞',  collapsed:false },
    { id:'p_home',   parentId:null,    name:'home',         color:'#ff9f43', glyph:'❯',  collapsed:false },
    { id:'p_house',  parentId:'p_home',name:'house-upkeep', color:'#ff6fae', glyph:'⚙',  collapsed:false },
    { id:'p_money',  parentId:'p_home',name:'finance',      color:'#b6c948', glyph:'§',  collapsed:false },
    { id:'p_health', parentId:null,    name:'health',       color:'#c78bff', glyph:'✦',  collapsed:false },
    { id:'p_read',   parentId:null,    name:'reading',      color:'#ffb000', glyph:'¶',  collapsed:false },
  ];

  const tasks = [
    // tdx-app
    mk('t1','p_tdx',null,'Ship recurrence builder UI', { due:d(0), labels:['l_deep'], notes:'Builder writes syntax; syntax editable by hand.', rec:'weekly on mon,wed,fri' }),
    mk('t1a','p_tdx','t1','Parse `every Nth weekday` form', { done:true }),
    mk('t1b','p_tdx','t1','Live next-3-occurrences preview', {}),
    mk('t1c','p_tdx','t1','Reuse syntax across tasks', { labels:['l_quick'] }),
    mk('t2','p_tdx',null,'Wire ⌘K command palette', { due:d(1), labels:['l_deep'] }),
    mk('t3','p_tdx',null,'Saved queries -> smart views', { due:d(-1), labels:['l_urgent'] }),
    mk('t3a','p_tdx','t3','Persist queries to localStorage', {}),
    mk('t4','p_tdx',null,'Fix scanline flicker on Safari', { labels:['l_bug'], due:d(3) }),
    mk('t5','p_tdx',null,'PWA manifest + service worker', { labels:['l_idea'], due:d(14) }),

    // infra
    mk('t6','p_infra',null,'Rotate API keys', { rec:'every 3 months on day 1', due:d(2), reminder:d(1), labels:['l_urgent'] }),
    mk('t7','p_infra',null,'Review backup integrity', { rec:'weekly on sun', due:d(3) }),
    mk('t8','p_infra',null,'Upgrade node 20 -> 22', { labels:['l_blocked','l_waiting'] }),

    // house-upkeep
    mk('h1','p_house',null,'Take out recycling', { rec:'weekly on tue', due:d(0), reminder:d(0) }),
    mk('h2','p_house',null,'Replace HVAC filter', { rec:'every 2 months on day 1', due:d(9) }),
    mk('h3','p_house',null,'Water the plants', { rec:'every 3 days', due:d(0), labels:['l_quick'] }),
    mk('h4','p_house',null,'Deep clean kitchen', { rec:'monthly on 1st sat', due:d(5) }),

    // finance
    mk('m1','p_money',null,'Pay rent', { rec:'monthly on day 1', due:d(-1), reminder:d(-3), labels:['l_urgent'] }),
    mk('m2','p_money',null,'Reconcile budget', { rec:'monthly on last fri', due:d(6) }),
    mk('m3','p_money',null,'Review subscriptions', { rec:'every 6 months on day 15', due:d(40) }),

    // health
    mk('he1','p_health',null,'Gym — push day', { rec:'weekly on mon,thu', due:d(0), labels:['l_deep'] }),
    mk('he2','p_health',null,'10k steps', { rec:'daily', due:d(0), labels:['l_quick'] }),
    mk('he3','p_health',null,'Dentist appointment', { due:d(12), reminder:d(11), labels:['l_errand'] }),
    mk('he4','p_health',null,'Refill prescription', { rec:'monthly on day 20', due:d(4), reminder:d(2) }),

    // reading
    mk('r1','p_read',null,'Finish "The Pragmatic Programmer"', { due:d(20), labels:['l_idea'] }),
    mk('r1a','p_read','r1','Ch. 7 — bend or break', {}),
    mk('r1b','p_read','r1','Ch. 8 — pragmatic projects', {}),
    mk('r2','p_read',null,'Weekly reading hour', { rec:'weekly on sat', due:d(2) }),
  ];

  function mk(id, projectId, parentId, title, o){
    o = o || {};
    return reactive({
      id, projectId, parentId, title,
      done: !!o.done,
      due: o.due || null,
      reminder: o.reminder || null,
      labels: o.labels || [],
      recurrence: o.rec || null,
      notes: o.notes || '',
      priority: o.priority || 0,
      size: o.size || 0,
      collapsed: false,
      createdAt: T(todayD),
      completedAt: o.done ? T(todayD) : null,
    });
  }

  const savedQueries = [
    { id:'sv_today',   name:'Today',     glyph:'☉', query:'status:open due:today',     system:true,  pinned:false },
    { id:'sv_open',    name:'Open',      glyph:'○', query:'status:open',               system:true,  pinned:true  },
    { id:'sv_overdue', name:'Overdue',   glyph:'!', query:'status:overdue',            system:true,  pinned:true  },
    { id:'sv_week',    name:'This week', glyph:'☰', query:'status:open due:week',      system:true,  pinned:false },
    { id:'sv_rec',     name:'Recurring', glyph:'↻', query:'recurring:true status:open',system:true,  pinned:false },
    { id:'sv_nodate',  name:'No date',   glyph:'∅', query:'due:none status:open',      system:true,  pinned:false },
    { id:'sv_urgent',  name:'Urgent',    glyph:'★', query:'label:urgent status:open',  system:false, pinned:false },
    { id:'sv_quick',   name:'Quick wins',glyph:'✦', query:'label:quick status:open',   system:false, pinned:false },
  ];

  const store = reactive({
    labels, projects, tasks, savedQueries,
    calendars: [],           // event categories (flat; mirror projects, no health/nesting)
    folders: [],             // note categories (nested; each maps to a vault subdir)
    COLORS, GLYPHS,
    // ui state
    view: { kind:'query', id:'sv_today', title:'Today', query:'status:open due:today' },
    selectedTaskId: null,
    draftTask: null,         // an unsaved new task, NOT in store.tasks until it has a name (e.6)
    detailOpen: false,
    completion: { open: true, done: false },   // which completion states the list includes (≥1 always on)
    searchActive: false,     // vim '/' free-text search is showing its results
    searchTerm: '',          // the current search string (remembered across view switches)
    searchResults: [],       // cross-type find hits ({type,id,title,…}) for the search-list
    _searchSeq: 0,           // guards against out-of-order async find responses
    healthFilter: null,      // a health-bar signal key while filtering a project view (transient)
    sortField: 'due',        // due | created | title | project | priority | size | tag | modified
    // per-field direction. 'asc' = ^, 'desc' = v.
    sortDirs: { due:'asc', created:'asc', title:'asc', project:'asc', priority:'desc', size:'desc', tag:'asc', modified:'desc' },
    // sort configuration (Shift+S popup, persisted per-user as users.sort_prefs)
    sortOrder: ['due','created','title','project','priority','size','tag','modified'],   // priority order for the `s` cycle
    sortEnabled: { due:true, created:true, title:true, project:true, priority:true, size:true, tag:true, modified:true },
    builderOpen: false,
    sidebarOpen: false,      // mobile slide-in
    navCollapsed: false,     // desktop: hide the sidebar column (toggled with n)
    deepNavCollapsed: false, // desktop: hide the app-switcher rail (toggled with N)
    deepNavOpen: false,      // mobile: the rail's own slide-in (the > button), independent of the app nav
    deepNavCursor: 0,        // keyboard cursor over the app rail (0 tasks · 1 events · 2 notes) when focusPane==='deepnav'
    navSections: { query:false, project:false, calendar:false, folder:false, label:false },  // collapsed sidebar sections (Tab)
    focusPane: 'list',       // 'list' | 'side' | 'query' | 'deepnav' — which window the keyboard drives
    sideFocusId: null,       // id of the keyboard-focused sidebar item
    moveId: null,            // id of the sidebar item being reordered (m = move mode)
    taskMoveId: null,        // id of the subtask being reordered in the task list (m = move mode)
    pendingNotesFocus: false,// set by quick-add Shift+Enter → detail opens focused in notes
    toasts: [],
    currentUser: null,       // { id, username, email } once authenticated; null = logged out
    // ---- calendar / events (D2) ----
    events: [],              // event occurrences for the calendar's visible range
    // Notes and the full event series aren't in the store (they're fetched per-screen), but
    // the markdown renderer needs to resolve [[t_0001]] / [[task:<uuid>]] links to a TITLE from
    // anywhere a body renders. fetchNotes/fetchEventList fill these; resolveLink reads them.
    notesRev: 0,             // bumped when notes changed outside the notes list → it reloads
    noteCache: [],           // last-fetched note list (id, title, readableId, …)
    eventCache: [],          // last-fetched event series (±1y window, deduped)
    eventDetailOpen: false,  // the event editor drawer
    editingEvent: null,      // the event being created/edited
    noteDetailOpen: false,   // the note PEEK drawer (metadata + light edit; §4)
    selectedNoteId: null,    // the note shown in the peek drawer
    dayDetailOpen: false,    // the calendar day-schedule drawer (§4.2; stacks left of the event drawer)
    dayDetailYmd: null,      // the day shown in the day-schedule drawer
    calMatchIds: null,       // event-id set when a query predicate narrows the calendar (null = no filter); shared by grid + day drawer
    displayOverride: null,   // 'grid'|'list' — the events screen's transient toggle (e.1); cleared on view change, pinned onto a view with `u`
    calFrom: null, calTo: null,  // current calendar range (to refetch after a mutate)
  });

  // ---- derived helpers (plain functions; components call them) ----
  store.ctx = () => ({ projects: store.projects, tasks: store.tasks, labels: store.labels,
    weekStart: (store.currentUser && store.currentUser.week_start) ?? 1 });
  store.projectById = (id) => store.projects.find(p=>p.id===id);
  store.labelById = (id) => store.labels.find(l=>l.id===id);
  // 'system' is a sentinel color that follows the active theme accent instead of a
  // fixed hex; resolve it wherever a project/view color is applied to a style.
  store.resolveColor = (c) => c==='system' ? 'var(--amber)' : c;
  // priority 0 (none) … 5 (very high)
  store.priorityLabel = (p) => ['','very low','low','medium','high','very high'][p] || '';
  // labels rendered everywhere (nav, filter, task detail) sorted alphabetically by
  // slug (lowercase, no spaces); storage order is left untouched.
  store.sortedLabels = () => [...store.labels].sort((a,b)=> Q.slug(a.name).localeCompare(Q.slug(b.name)));
  store.childProjects = (pid) => store.projects.filter(p=>p.parentId===pid);
  // flat, depth-tagged list in tree order (parent then its children) — for ordered
  // project pickers (task detail select, project-modal parent select)
  store.projectTree = () => {
    const out = [];
    const walk = (p, depth) => { out.push({ p, depth }); store.childProjects(p.id).forEach(c=>walk(c, depth+1)); };
    store.projects.filter(p=>!p.parentId).forEach(r=>walk(r, 0));
    return out;
  };
  store.reparentProject = (p, parentId) => { p.parentId = parentId || null; };

  // ---- per-app categories (D2 2E): calendars (events) + folders (notes) ----
  // Which app the active view belongs to (calendar→events, notes→notes, else tasks).
  store.currentApp = () => {
    const k = store.view.kind;
    return k==='calendar' ? 'events' : k==='notes' ? 'notes' : 'tasks';
  };
  // The nav "category" kind for the current app (project / calendar / folder).
  store.categoryKind = () => {
    const a = store.currentApp();
    return a==='events' ? 'calendar' : a==='notes' ? 'folder' : 'project';
  };
  store.calendarById = (id) => store.calendars.find(c=>c.id===id);
  store.folderById = (id) => store.folders.find(f=>f.id===id);
  store.childFolders = (fid) => store.folders.filter(f=>f.parentId===fid);
  // Every folder by name, subfolders under their parent, numbers in counting order (2 before 10):
  // the order for finding one in a list. The sidebar keeps its own, which `m` can rearrange, and so
  // does store.folders, because a folder's place in it is saved as its position.
  const byName = new Intl.Collator(undefined, { numeric:true, sensitivity:'base' });
  store.folderTree = () => {
    const out = [];
    const walk = (parentId, depth) => store.folders.filter(f=>(f.parentId||null)===parentId)
      .sort((a,b)=>byName.compare(a.name, b.name))
      .forEach(f=>{ out.push({ f, depth }); walk(f.id, depth+1); });
    walk(null, 0);
    return out;
  };
  store.reparentFolder = (f, parentId) => { f.parentId = parentId || null; };
  // ---- the vault's BASE DIRECTORY, as a folder (audit n.16) ------------------------------
  // A note at the top of the vault has folderId === null. That's not "unassigned": folders are
  // derived from the vault's DIRECTORIES, so null IS the root directory — already a real, writable
  // destination. It didn't need creating, it needed a NAME. The user supplies one in preferences
  // (default 'Inbox'; blank = hidden, which is exactly how notes behaved before this existed).
  //
  // It is SYNTHETIC and must never enter store.folders: the diff-sync watcher snapshots that array
  // and would try to POST it as a real folder. It's also flat by nature — no children, no parent —
  // because on disk every top-level folder ALREADY lives inside it.
  store.BASE_FID = '__base__';   // a sentinel VIEW id; it never goes over the wire
  store.rootFolder = () => {
    const raw = ((store.currentUser && store.currentUser.notes_root_name) || '').trim();
    if(!raw) return null;                                       // unnamed → the row is hidden
    // a real folder by the same name makes `folder:<name>` ambiguous — the server resolves that
    // in the data's favor, so say so here: the row is tagged, and the user can rename either one
    const clash = store.folders.some(f => Q.slug(f.name) === Q.slug(raw));
    return { id: store.BASE_FID, name: clash ? raw+' (base)' : raw, glyph:'❯', color:'system', synthetic:true, clash };
  };
  // ---- "all calendars": the unfiltered events view, as a nav row (audit e.10) --------------
  // Every way into the events app applied a FILTER — each saved view carries a query, each
  // calendar in the nav is a filter — so there was no entry meaning "show me everything". The
  // unfiltered state already existed (store.openCalendar → calendarId:null); it just had no row
  // and NO KEYBOARD PATH: the only caller was the ✕ on the filter chip, so a keyboard user who
  // picked a calendar could never get back.
  //
  // NOT the notes base directory's twin. That row is a FILTER (notes with folderId === null);
  // this one is the ABSENCE of a filter. So it needs no sentinel: openCalendar()'s view id IS
  // 'calendar', and reusing it as the row id makes the sidebar's cursor-restore match for free.
  store.ALL_CID = 'calendar';
  store.allCalendars = () => {
    const raw = ((store.currentUser && store.currentUser.calendars_all_name) || '').trim();
    if(!raw) return null;                                       // unnamed → the row is hidden
    return { id: store.ALL_CID, name: raw, glyph:'❖', color:'system', synthetic:true };
  };
  // generic category accessors so the sidebar + keyboard nav can treat
  // project/calendar/folder uniformly (calendars are flat → no children).
  store.catChildren = (kind, id) =>
    kind==='project' ? store.childProjects(id) :
    kind==='folder'  ? store.childFolders(id) : [];
  store.catById = (kind, id) =>
    kind==='project' ? store.projectById(id) :
    kind==='calendar'? store.calendarById(id) : store.folderById(id);
  store.catRoots = (kind) =>
    kind==='project' ? store.projects.filter(p=>!p.parentId) :
    kind==='calendar'? store.calendars :
    store.folders.filter(f=>!f.parentId);
  // count badge: open root tasks for a project; (events/notes load lazily, so
  // calendars/folders return null → the nav omits the badge for them)
  store.catCount = (kind, id) => kind==='project' ? store.projectCount(id) : null;
  store.catActive = (kind, node) => {
    const v = store.view;
    if(kind==='project') return v.kind==='project' && v.id===node.id;
    if(kind==='calendar') return v.kind==='calendar' && v.calendarId===node.id;
    return v.kind==='notes' && v.folderId===node.id;   // the base row uses BASE_FID, so this covers it too
  };
  store.openCatView = (kind, node) =>
    kind==='project' ? store.openProjectView(node) :
    kind==='calendar'? store.openCalendarView(node) : store.openFolderView(node);
  // a saved view belongs to the app(s) of its explicit type: tokens; a view with NO type:
  // is a plain task query (status:/due:/… apply to tasks) → it belongs to the Tasks app only,
  // so task filters don't clutter the Events/Notes nav. Drives the per-app views list.
  store.viewMatchesApp = (sv, app) => {
    const types = new Set();
    for(const t of Q.parse(sv.query||'').terms)
      if(t.field==='type' && !t.neg) for(const tok of String(t.value).split(',').map(s=>s.trim())) if(tok) types.add(tok);
    if(!types.size) return app==='tasks';   // no type: → Tasks app only
    return types.has(({ tasks:'task', events:'event', notes:'note' })[app]);
  };
  store.appQueries = () => store.savedQueries.filter(sv => store.viewMatchesApp(sv, store.currentApp()));
  // the editable saved view backing the current query (the view itself, or — for a 'custom'
  // draft edited off a saved view — its origin). null for system/seed views or a fresh query;
  // drives the query bar's in-place Update action (§1).
  store.activeSavedQuery = () => {
    const v = store.view;
    const id = store.savedQueries.some(s=>s.id===v.id) ? v.id : v.originId;
    const sv = id ? store.savedQueries.find(s=>s.id===id) : null;
    return (sv && !sv.system) ? sv : null;
  };
  // ---- sort configuration (Shift+S popup; persisted as users.sort_prefs) ----
  const SORT_KEYS = ['due','created','title','project','priority','size','tag','modified'];
  const DEFAULT_SORT_DIRS = { due:'asc', created:'asc', title:'asc', project:'asc', priority:'desc', size:'desc', tag:'asc', modified:'desc' };
  // pure: turn a (possibly null/partial) stored prefs object into a clean {order,enabled,dirs}
  store.normalizeSortPrefs = (p) => {
    const order = (p && Array.isArray(p.order)) ? p.order.filter(k=>SORT_KEYS.includes(k)) : [];
    for(const k of SORT_KEYS) if(!order.includes(k)) order.push(k);   // backfill any missing
    const enabled = {}, dirs = {};
    for(const k of SORT_KEYS){
      enabled[k] = !(p && p.enabled && p.enabled[k]===false);
      dirs[k] = (p && p.dirs && (p.dirs[k]==='asc' || p.dirs[k]==='desc')) ? p.dirs[k] : DEFAULT_SORT_DIRS[k];
    }
    if(!SORT_KEYS.some(k=>enabled[k])) enabled[order[0]] = true;   // keep ≥1 on
    return { order, enabled, dirs };
  };
  // load stored prefs into the live session state (startup / after save)
  store.applySortPrefs = (p) => {
    const n = store.normalizeSortPrefs(p);
    store.sortOrder = n.order;
    for(const k of SORT_KEYS){ store.sortEnabled[k] = n.enabled[k]; store.sortDirs[k] = n.dirs[k]; }
    // start on the top enabled sort; never land on 'size' when Fibonacci sizing is off
    const fib = store.currentUser && store.currentUser.fib_sizing;
    const first = store.sortOrder.find(k=>store.sortEnabled[k] && (k!=='size' || fib));
    if(first) store.sortField = first;
  };
  // Perf (Milestone 1, docs/PERFORMANCE_PLAN.md): index tasks by id and by parent so subtask
  // and by-id lookups are O(1) instead of an O(n) scan every call — this was the hot path behind
  // keyboard-nav lag (one j/k press did ~300 subtask filters). The computeds invalidate precisely:
  // _byId only when a task is added/removed (reads t.id), _children only on add/remove/reparent
  // (reads t.parentId) — so routine done/due edits never rebuild them.
  const _byId = computed(() => { const m = new Map(); for(const t of store.tasks) m.set(t.id, t); return m; });
  const _children = computed(() => {
    const m = new Map();
    for(const t of store.tasks){ if(t.parentId){ const a = m.get(t.parentId); if(a) a.push(t); else m.set(t.parentId, [t]); } }
    return m;
  });
  store.subtasks = (tid) => _children.value.get(tid) || [];
  // the uncommitted draft is findable by id too, so the detail drawer can edit it like any task
  // (it just isn't in store.tasks yet — see startDraftTask)
  store.taskById = (id) => (store.draftTask && store.draftTask.id===id) ? store.draftTask : _byId.value.get(id);

  // count open tasks for a project incl. subprojects
  // exact: a project's count is its own open root tasks, not its subprojects'
  // (matches the project view / `project:` token, which no longer cascade)
  // One pass builds open-root-count per project → O(1) lookup (was an O(n) filter per project
  // row on every sidebar render); invalidates only on done/parentId/projectId changes.
  const _openByProject = computed(() => {
    const m = new Map();
    for(const t of store.tasks){ if(!t.done && !t.parentId) m.set(t.projectId, (m.get(t.projectId)||0)+1); }
    return m;
  });
  store.projectCount = (pid) => _openByProject.value.get(pid) || 0;
  // count matching root TASKS for a query (the client Q engine is task-only). Strip type:
  // first — the engine has no 'type' field, so an unstripped `type:task` would match nothing.
  // Memoized per query (each a computed, auto-invalidated on the fields it reads) so the badge
  // fan-out — one full scan per saved view + label + project — is O(1) on re-renders with no task
  // change. Capped so transient search-edit query strings can't leak the map.
  const _qc = new Map();
  store.queryCount = (q) => {
    let c = _qc.get(q);
    if(!c){
      if(_qc.size > 256) _qc.clear();
      c = computed(() => Q.run(Q.build(Q.parse(q).terms.filter(t=>t.field!=='type')), store.ctx()).filter(t=>!t.parentId).length);
      _qc.set(q, c);
    }
    return c.value;
  };
  // whether a saved view is client-countable: only task/no-type views (events/notes need the
  // server) — drives whether the nav shows a count badge for it.
  store.viewCountable = (sv) => {
    for(const t of Q.parse(sv.query||'').terms)
      if(t.field==='type' && !t.neg) for(const tok of String(t.value).split(',').map(s=>s.trim()))
        if(tok==='event' || tok==='note') return false;
    return true;
  };

  // Resolve a link target for the markdown renderer (§5): either a TYPED uuid link
  // ([[task:<uuid>]], type given) or a readable id ([[t_0001]], type null). Returns
  // { type, id, title } or null. Reads the reactive caches, so a body re-renders on its
  // own once fetchNotes/fetchEventList land. A cross-user ref (alice_t_0001) never
  // resolves here — the client only holds your own items — so it renders as plain text.
  store.resolveLink = (type, id) => {
    if(!id) return null;
    const hit = (t, o) => o ? { type:t, id:o.id, title:o.title || '' } : null;
    if(type==='task')  return hit('task',  store.tasks.find(t=>t.id===id));
    if(type==='event') return hit('event', store.eventCache.find(e=>e.id===id) || store.events.find(e=>e.id===id));
    if(type==='note')  return hit('note',  store.noteCache.find(n=>n.id===id));
    if(type) return null;
    const rid = String(id).toLowerCase();
    const byRid = (o) => (o.readableId||'').toLowerCase() === rid;
    return hit('task',  store.tasks.find(byRid))
        || hit('event', store.eventCache.find(byRid) || store.events.find(byRid))
        || hit('note',  store.noteCache.find(byRid));
  };

  // completion filter (open / completed pills + the list-head toggle). A task passes if
  // its completion state is currently included; ≥1 of {open, done} is always on.
  store.completionPass = (t) => (store.completion.open && !t.done) || (store.completion.done && t.done);
  store.toggleCompletion = (key) => {            // 'open' | 'done' — never deselect the last one on
    const c = store.completion, other = key==='open' ? 'done' : 'open';
    if(c[key] && !c[other]) return;              // it's the only one selected → keep it
    c[key] = !c[key];
  };

  // ---- project health (t_867) -------------------------------------------------
  // Completeness signals over a project's OPEN ROOT tasks. One source of truth drives
  // both the health-bar counts and the click-to-filter predicate (so they can't drift).
  store.healthSignals = () => {
    const fib = store.currentUser && store.currentUser.fib_sizing;
    const overdue = t => !!t.due && Rec.daysBetween(Rec.startOfDay(new Date()), Rec.parseYMD(t.due)) < 0;
    // name = label in the project-editor config; label = label on the health bar
    return [
      { key:'no-due',      icon:'◷', name:'due date', label:'no due',      test:t=>!t.due },
      { key:'no-tag',      icon:'#', name:'tag',       label:'no tag',      test:t=>!(t.labels && t.labels.length) },
      { key:'no-priority', icon:'⚑', name:'priority',  label:'no priority', test:t=>!t.priority },
      ...(fib ? [{ key:'no-size', icon:'Σ', name:'size', label:'no size', test:t=>!t.size }] : []),
      { key:'no-notes',    icon:'¶', name:'notes',     label:'no notes',    test:t=>!(t.notes && t.notes.trim()) },
      { key:'overdue',     icon:'!', name:'overdue',   label:'overdue',     test:overdue },
    ];
  };
  // counts for only the checks this project has enabled (project.health = key array)
  store.projectHealth = (pid) => {
    const p = store.projectById(pid);
    const enabled = (p && Array.isArray(p.health)) ? p.health : [];
    if(!enabled.length) return [];
    const ts = store.tasks.filter(t => t.projectId===pid && !t.parentId && !t.done);
    return store.healthSignals().filter(s=>enabled.includes(s.key))
      .map(s => ({ key:s.key, icon:s.icon, label:s.label, count: ts.filter(s.test).length }));
  };
  // saved views pinned to the top header (rendered in savedQueries array order)
  store.pinnedViews = () => store.savedQueries.filter(s=>s.pinned);
  // labels pinned to the header (after the views); same toggle works on either
  store.pinnedLabels = () => store.labels.filter(l=>l.pinned);
  store.togglePin = (item) => { item.pinned = !item.pinned; };   // reactive → autosave fires

  // the visible, sorted root tasks for the current view (shared by list + keyboard nav)
  store.currentQuery = () => {
    const v = store.view;
    // a project view queries by the project's readable id (p_0042) — exact like the internal id,
    // but human-readable and copy-pasteable in the header. Fall back to the id if it's unset.
    if(v.kind==='project'){ const p = store.projectById(v.id); return 'project:'+((p && p.readableId) || v.id); }
    return v.query||'';
  };
  // the app types the active query selects (non-negated type: tokens; [] = no type: term)
  store.queryTypes = () => {
    const set = new Set();
    for(const t of Q.parse(store.currentQuery()).terms){
      if(t.field==='type' && !t.neg) for(const tok of String(t.value).split(',').map(s=>s.trim())) if(tok) set.add(tok);
    }
    return [...set];
  };
  // the current app's own entity type (Tasks→task, Events→event, Notes→note)
  store.nativeType = () => ({ tasks:'task', events:'event', notes:'note' })[store.currentApp()];
  // mixed view = the query selects a type beyond the current app's own. Each app keeps its
  // native screen (task tree / calendar grid / notes list) for its own type or no type:;
  // broadening (e.g. type:event,task in the Events app) falls back to the shared mixed list.
  // ---- presentation: grid vs list on the events screen (audit e.1) --------------------
  // Grid-vs-list is VIEW metadata (saved_queries.display), never a query term — the query
  // language is parity-locked and type-agnostic, and 'list' means nothing to tasks/notes.
  // A date-range query fights the grid (a calendar IS already a date filter, and it owns what
  // gets fetched), so 'auto' renders those as a list and keeps the grid for everything else.
  store.isDateRangeQuery = (q) =>
    Q.parse(q || '').terms.some(t => !t.neg && (t.field==='due' || t.field==='created' || t.field==='edited'));
  // the saved view behind the current screen — INCLUDING system/seed views (activeSavedQuery
  // deliberately excludes them, since they can't be updated; we still want to read their display)
  store.currentSavedView = () => {
    const v = store.view;
    const id = store.savedQueries.some(s=>s.id===v.id) ? v.id : v.originId;
    return id ? (store.savedQueries.find(s=>s.id===id) || null) : null;
  };
  // A grid can only draw DATEABLE things: tasks and events both have a date, notes don't — so a
  // query touching notes can never be a grid (e.5). Tasks + events on a grid together is fine.
  store.gridAllowed = () => {
    const app = store.currentApp();
    if(app !== 'tasks' && app !== 'events') return false;
    return store.queryTypes().every(t => t==='task' || t==='event');
  };
  store.viewDisplay = () => {
    if(store.displayOverride) return store.displayOverride;          // the session's toggle wins
    const sv = store.currentSavedView();
    const d = (sv && sv.display) || 'auto';
    if(d==='grid' || d==='list') return d;                           // pinned on the view
    // auto = the app's NATIVE presentation. Events are a calendar by nature — except for a
    // date-range query, which fights the grid (e.1). Tasks/notes are lists by nature.
    if(store.currentApp() !== 'events') return 'list';
    return store.isDateRangeQuery(store.currentQuery()) ? 'list' : 'grid';
  };
  // does THIS screen render the calendar grid? (the one question the templates + onKey ask)
  store.showsGrid = () => store.gridAllowed() && store.viewDisplay()==='grid';
  store.eventsAsList = () => store.currentApp()==='events' && !store.showsGrid();
  store.toggleDisplay = () => {
    if(!store.gridAllowed() && store.viewDisplay()==='list'){
      store.toast('no grid for this query — notes have no date to place');   // e.5
      return;
    }
    store.displayOverride = store.viewDisplay()==='list' ? 'grid' : 'list';
    const sv = store.currentSavedView();
    const pin = sv && !sv.system ? ' · q then u to pin it to this view' : '';
    store.toast((store.displayOverride==='grid' ? 'calendar' : 'list') + ' view' + pin);
  };
  // ---- grid filtering: SERIES vs OCCURRENCE (audit e.1) -------------------------------
  // The grid draws OCCURRENCES; the unified query matches SERIES. Filtering by matched-id alone
  // therefore CANNOT express a date range — a weekly standup that matches `due:this-week` puts its
  // id in the set, and every one of its 17 monthly occurrences stays on the grid (which is why the
  // calendar looked unfiltered). So compose two passes:
  //   1. series-level  — calMatchIds (label: / calendar: / category: / text)
  //   2. occurrence-level — `due:` evaluated against THIS occurrence's own date, which is the same
  //      due:→occurrence mapping the server does in unifiedQuery (*AsTask). Reuses the parity engine.
  let _dueSrc = null, _dueProg = null;
  store.calDueTerms = () => {
    const q = store.currentQuery() || '';
    if(q !== _dueSrc){ _dueSrc = q; _dueProg = { terms: Q.parse(q).terms.filter(t => t.field==='due') }; }
    return _dueProg;
  };
  store.calShows = (ev) => {
    if(store.calMatchIds && !store.calMatchIds.has(ev.id)) return false;   // pass 1
    const prog = store.calDueTerms();
    if(!prog.terms.length) return true;
    return Q.evaluate({ due: ev.date }, prog, store.ctx());                // pass 2
  };
  // ---- what the grid may DRAW: the type: rule, same as everywhere else (audit e.5) -----
  // The task overlay predates the type: rule and was gated on "does a predicate exist", which
  // was wrong both ways (type:event still drew tasks; any predicate hid tasks you'd asked for).
  // no type: at all → every type (the §3.1 rule).
  store.gridShowsTasks = () => { const ts = store.queryTypes(); return !ts.length || ts.includes('task'); };
  store.gridShowsEvents = () => { const ts = store.queryTypes(); return !ts.length || ts.includes('event'); };
  // A dated task passes if its type is wanted AND the query matches it — evaluated SYNCHRONOUSLY
  // by the client engine, the same one the task list uses (so grid and list can't disagree).
  //
  // This deliberately does NOT use a server match-set. Events need one (only the server expands
  // recurrences), but every task is already in the store. An async id-set starts out null, and
  // "null" has to mean "no filter" — so the grid painted EVERY dated task in the window before the
  // fetch landed, which on the Tasks screen is the very first thing you see. No async, no window.
  let _tqSrc = null, _tqProg = null;
  store.gridTaskQuery = () => {
    const q = store.currentQuery() || '';
    if(q !== _tqSrc){ _tqSrc = q; _tqProg = { terms: Q.parse(q).terms.filter(t => t.field !== 'type') }; }
    return _tqProg;   // type: is the gate above; the client engine has no 'type' field
  };
  store.taskShows = (t) => {
    if(!store.gridShowsTasks()) return false;
    const prog = store.gridTaskQuery();
    if(!prog.terms.length) return true;
    return Q.evaluate(t, prog, store.ctx());
  };
  store.isMixedView = () => {
    if(store.view.kind==='project') return false;
    const ts = store.queryTypes();
    if(ts.length===0) return false;                          // no type: → native screen
    return !(ts.length===1 && ts[0]===store.nativeType());   // exactly the app's own type → native
  };
  // the current query with type:/-type: stripped — fed to the client Q engine, which has no
  // 'type' field (a type: term would hit the text-match fallback and wrongly empty the list).
  // NOT applied to currentQuery() itself, which must keep type: for display + the mixed path.
  store.taskQuery = () => Q.build(Q.parse(store.currentQuery()).terms.filter(t => t.field!=='type'));
  // The '/' find (2E §3.4): a throwaway, text-only live find across ALL types
  // (tasks + events + notes) — distinct from the categorical query system. Each
  // word is matched as a literal text term (quoted so a stray `due:`/`label:` in the
  // find box stays plain text, never a field), AND-ed, over title + body/notes. Backed
  // by the same unified engine as the mixed list (store.runQuery), results land in
  // store.searchResults for the search-list surface. No save, no categories.
  // The one exception is an item's id: that item comes first, then whatever mentions it.
  store.runSearch = async () => {
    const term = (store.searchTerm||'').trim();
    if(!term){ store.searchResults = []; return; }
    const seq = ++store._searchSeq;
    const ask = (q) => store.runQuery('type:task,event,note '+q);
    const id = store.asItemId(term);
    const words = (id||term).split(/\s+/).filter(Boolean).map(w => '"'+w.replace(/"/g,'')+'"');
    const [named, items] = await Promise.all([id ? ask('id:'+id) : null, ask(words.join(' '))]);
    if(seq !== store._searchSeq) return;   // a newer keystroke superseded this one
    const first = named || [];
    store.searchResults = [...first, ...(items||[]).filter(x => !first.some(f => f.id===x.id))];
  };
  // The id of a task, event or note, as someone types it: `T_42` and `id:t_42` are 't_0042'.
  // null for any other text.
  store.asItemId = (text) => {
    const m = /^(?:id:)?([ten])_0*(\d+)$/i.exec((text||'').trim());
    return m ? m[1].toLowerCase()+'_'+m[2].padStart(4,'0') : null;
  };
  // Filter [{ title, readableId, … }] for a link picker: by title, or by id as it's being typed.
  // The item whose id it is exactly comes first, so a full `limit` of others can't push it out.
  store.matchItems = (items, text, limit) => {
    const q = (text||'').trim().toLowerCase(), id = store.asItemId(q);
    const isIt = (x) => !!id && x.readableId===id;   // an item can have no id yet
    const exact = items.filter(isIt);
    const rest = items.filter(x => !isIt(x)
      && ((x.title||'').toLowerCase().includes(q) || (/^[ten]_/.test(q) && (x.readableId||'').startsWith(q))));
    return [...exact, ...rest].slice(0, limit);
  };
  // Cached (Milestone 1): the filtered+sorted root list is recomputed only when its inputs
  // change (the query/view/sort/completion/health-filter or a task field it reads) — so repeated
  // reads within a render, and every j/k press (which changes only the cursor, not tasks), are
  // cache hits instead of a full re-query + re-sort.
  const _visibleRoots = computed(() => {
    const ctx = store.ctx();
    const q = store.taskQuery();   // type: stripped — client Q has no 'type' field
    let matched = Q.run(q, ctx);
    if(!/status:done|is:done/.test(q)) matched = matched.filter(store.completionPass);
    const matchedIds = new Set(matched.map(t=>t.id));
    const roots = []; const seen = new Set();
    for(const t of matched){
      let r=t; while(r.parentId){ const p=store.taskById(r.parentId); if(!p) break; r=p; }
      if(!seen.has(r.id)){ seen.add(r.id); roots.push(r); }
    }
    let list = store.completion.done ? roots : roots.filter(r=>!r.done || matchedIds.has(r.id));
    const by = store.sortField;
    const dir = (store.sortDirs && store.sortDirs[by]) === 'desc' ? -1 : 1;  // ^ = asc, v = desc
    // ascending comparator per field; direction flips it
    const tagKey = t => (t.labels||[]).map(id=>{ const l=store.labelById(id); return l?l.name:''; }).filter(Boolean).sort().join('');
    const cmp = (a,b) => {
      if(by==='due')      return (a.due||'9999').localeCompare(b.due||'9999');
      if(by==='created')  return (a.createdAt||'').localeCompare(b.createdAt||'');
      if(by==='title')    return a.title.localeCompare(b.title);
      if(by==='project'){ const ap=(store.projectById(a.projectId)||{}).name||''; const bp=(store.projectById(b.projectId)||{}).name||''; return ap.localeCompare(bp); }
      if(by==='priority') return (a.priority||0)-(b.priority||0);
      if(by==='size')     return (a.size||0)-(b.size||0);
      if(by==='tag')      return tagKey(a).localeCompare(tagKey(b));
      if(by==='modified') return (a.updatedAt||'').localeCompare(b.updatedAt||'');
      return 0;
    };
    list = [...list].sort((a,b)=> dir * cmp(a,b));
    // health-bar click-to-filter: narrow a project view to one completeness gap
    if(store.view.kind==='project' && store.healthFilter){
      const sig = store.healthSignals().find(s=>s.key===store.healthFilter);
      if(sig) list = list.filter(sig.test);
    }
    return list;
  });
  store.visibleRoots = () => _visibleRoots.value;

  // Flattened, ordered list of every on-screen task row (each visible root then,
  // unless collapsed, its subtasks depth-first) — matches what TaskList renders,
  // so j/k keyboard nav steps through subtasks too instead of skipping them.
  // Cached alongside _visibleRoots so a keypress reuses it (reads collapsed + subtasks).
  const _visibleRows = computed(() => {
    const out = [];
    const walk = (t) => {
      out.push(t);
      if(!t.collapsed) store.subtasks(t.id).forEach(walk);
    };
    store.visibleRoots().forEach(walk);
    return out;
  });
  store.visibleRows = () => _visibleRows.value;

  // When a task is created from within a view, seed it with the attributes the
  // view filters on, so it stays visible. We apply Status, Due, Labels and
  // Project deterministically; Flags (recurring/reminder/is/has) and free text
  // are ignored (see store.viewWarn). For dates we pick the day closest to today
  // that satisfies the view's due/status terms — reusing the query engine itself.
  const APPLIED_FIELDS = new Set(['project','label','status','due','folder','calendar','category']);
  // The view's implied fields, in the creation engine's ABSTRACT vocabulary
  // ({labels, category, date, done}) — CL.apply maps them onto each type's own columns
  // (category → projectId / folderId / calendarId; date → due / reviewAt / startAt),
  // exactly as the query engine already maps `due:` and `category:` per type.
  //
  // This is what lets a note created in a `label:work` view actually STAY in that view
  // — and it's why the quick-add's ⚠ shrinks instead of getting louder: the fields it
  // used to warn about are now applied.
  const CAT_FIELD = { task:'project', note:'folder', event:'calendar' };
  const CAT_LIST  = { task:'projects', note:'folders', event:'calendars' };
  store.defaultsFor = (type) => {
    const out = { labels: [] };
    const terms = Q.parse(store.currentQuery()).terms;
    const ctx = store.ctx();

    // category: the first matching project / folder / calendar (by id or name slug).
    // `category:` is the cross-app spelling of the same idea, so it counts too.
    const catField = CAT_FIELD[type] || 'project';
    const ct = terms.find(t => (t.field===catField || t.field==='category') && !t.neg);
    if(ct){
      const list = store[CAT_LIST[type] || 'projects'] || [];
      const hit = list.find(c => c.id===ct.value || Q.slug(c.name)===Q.slug(ct.value));
      if(hit) out.category = hit.id;
    }

    // labels: every non-negated label term, comma-lists expanded (OR -> apply all)
    terms.filter(t => t.field==='label' && !t.neg).forEach(t => {
      t.value.split(',').forEach(name => {
        const lab = store.labels.find(l => Q.slug(l.name)===Q.slug(name));
        if(lab && !out.labels.includes(lab.id)) out.labels.push(lab.id);
      });
    });

    // create it already done when the view filters to completed — either a status:done
    // query term, or the completion pills set to completed-only (open off). Tasks only:
    // notes and events have no done state.
    if(type==='task' && (terms.some(t => t.field==='status' && t.value==='done' && !t.neg) ||
       (store.completion.done && !store.completion.open))) out.done = true;

    // date: closest-to-today date satisfying every due/status term. due:none means "no
    // date", which a new item already satisfies, so leave it unset. The probe is
    // type-agnostic: it asks the QUERY ENGINE which day passes, and the engine already
    // reads a note's `due:` as its review date.
    const dateTerms = terms.filter(t => t.field==='due' || t.field==='status');
    const hasDateConstraint = dateTerms.some(t =>
      t.field==='due' || t.value==='today' || t.value==='overdue');
    const wantsNoDue = terms.some(t => t.field==='due' && t.value==='none' && !t.neg);
    if(hasDateConstraint && !wantsNoDue){
      const base = Rec.startOfDay(new Date());
      // future-first: closest date that satisfies the due/status terms, preferring
      // today/upcoming over past (so a due:<weekdays> view lands a new item on the
      // next selected weekday). Regression-free for the other due filters.
      const offsets = [0];
      for(let i=1; i<=400; i++){ offsets.push(i); }
      for(let i=1; i<=400; i++){ offsets.push(-i); }
      for(const delta of offsets){
        const cand = { due: Rec.ymd(Rec.addDays(base, delta)), done: !!out.done,
          parentId:null, recurrence:null, labels:[], title:'', notes:'' };
        if(dateTerms.every(t => Q.evaluate(cand, { terms:[t], ok:true }, ctx))){
          out.date = cand.due; break;
        }
      }
    }
    return out;
  };
  // the task-shaped view of the same thing (projectId/due), kept because it's the shape
  // the store's own golden pins. Key order matches the original build order.
  store.viewDefaults = () => {
    const d = store.defaultsFor('task');
    const out = { labels: d.labels };
    if(d.category !== undefined) out.projectId = d.category;
    if(d.done !== undefined) out.done = d.done;
    if(d.date !== undefined) out.due = d.date;
    return out;
  };

  // True when the current view filters on parameters we can't apply to a new task
  // (Flags or free text) — drives the quick-add warning indicator. Two exemptions, both
  // things a brand-new task ALREADY satisfies, so warning about them is just noise:
  //   · `has:no-labels` ("no tag") — a new task has no labels.
  //   · `type:` that includes task — a new task IS a task. Every default task view now carries
  //     `type:task` (the §3.1 type: rule), which lit this warning on Today/Open/This week.
  const satisfiedByNewTask = (t) => {
    if(t.neg) return false;                                   // -type:task / -has:no-labels do exclude it
    if(t.field==='has' && t.value==='no-labels') return true;
    if(t.field==='type') return String(t.value).split(',').map(s=>s.trim()).includes('task');
    return false;
  };
  store.viewWarn = () =>
    Q.parse(store.currentQuery()).terms.some(t =>
      !APPLIED_FIELDS.has(t.field) && !satisfiedByNewTask(t));

  // ---- the creation language's context (CL.apply) -------------------------------------
  // CL.parse is PURE — it hands back label NAMES and a category NAME. Every side effect
  // (creating a label) and every lookup lives here, on the store.
  //   known()        gates `/`: a label auto-creates, but a project/folder/calendar can't,
  //                  so an unknown `/xyz` stays visible in the title instead of vanishing.
  //   findCategory() resolves it, using the QUERY ENGINE'S OWN name rule (CL.nameMatch =
  //                  catNameMatch), so `/tdx` finds `tdx-app` exactly as `project:tdx` does.
  const catList = (kind) => kind==='folder' ? store.folders
    : kind==='calendar' ? store.calendars : store.projects;
  store.clCtx = (type) => ({
    defaults: store.defaultsFor(type),
    addLabel: (name) => store.addLabel(name),          // creates on demand — apply-time only
    findCategory: (kind, name) => catList(kind).find(c => CL.nameMatch(c.name, name)) || null,
  });
  store.clKnown = (kind, name) => catList(kind).some(c => CL.nameMatch(c.name, name));
  // Ghost-completion, shared by every quick-add: the grey suffix of the first candidate
  // whose name extends the trailing token. Candidates depend on the SIGIL, not the app —
  // labels for `#`, the type's categorizer for `/`, and a fixed vocabulary for `$` (the
  // date words are the only ones a user can't discover from their own data).
  const DATE_WORDS = ['today','tomorrow', ...CL.WD_FULL];
  store.clCandidates = (type, sigil) =>
    sigil==='#' ? store.sortedLabels().map(l => l.name)
    : sigil==='/' ? catList(CL.CATEGORY_OF[type] || 'project').map(c => c.name)
    : sigil==='$' ? DATE_WORDS
    : [];
  store.clGhost = (text, type) => {
    const f = CL.fragment(text, type);
    if(!f || !f.fragment) return '';
    const frag = f.fragment.toLowerCase();
    const hit = store.clCandidates(type, f.sigil)
      .find(n => n.toLowerCase() !== frag && n.toLowerCase().startsWith(frag));
    return hit ? hit.slice(f.fragment.length) : '';
  };

  // ---- mutations ----
  store.toast = (msg, opts) => {
    const id = uid('toast'); store.toasts.push({ id, msg });
    const dur = (opts && opts.duration) || 2200;   // undo uses a longer window so you can read what reverted
    setTimeout(()=>{ const i = store.toasts.findIndex(t=>t.id===id); if(i>=0) store.toasts.splice(i,1); }, dur);
  };

  // an editor with unsaved work registers store.dirtyCheck (() => bool); switching
  // views (apps, saved queries, projects…) routes through here, so this one guard
  // catches every "navigate away and lose my edits" path.
  store.dirtyCheck = null;
  // Modals (event/task editors) stack OVER the main editor, so they can't use the
  // single dirtyCheck slot without clobbering it. They register here instead; the
  // refresh/close-tab guard (beforeunload) consults dirtyCheck + every registered
  // checker. Returns an unregister fn for the component's beforeUnmount.
  store._dirtyCheckers = new Set();
  store.registerDirty = (fn) => { store._dirtyCheckers.add(fn); return () => store._dirtyCheckers.delete(fn); };
  store.isAnyDirty = () => {
    try { if(store.dirtyCheck && store.dirtyCheck()) return true; } catch(e){ /* ignore a torn-down checker */ }
    return store.isDrawerDirty();
  };
  // just the drawers: opening one over the full note editor leaves that editor's draft alone
  store.isDrawerDirty = () => {
    for(const fn of store._dirtyCheckers){ try { if(fn()) return true; } catch(e){ /* ignore */ } }
    return false;
  };
  // ---- the shared list cursor (audit a.2) -------------------------------------------------
  // J/K walk the list UNDER an open drawer and swap which item it shows, without closing it
  // (j/k belong to the drawer's own fields). That worked for tasks only, because detailSwap was
  // hard-wired to store.visibleRows() + selectedTaskId. Instead of copying it per list, whichever
  // list is on screen REGISTERS a cursor here, and every drawer calls the one listSwap().
  //   rows()  → the items, in display order
  //   index() → the current position
  //   go(i)   → move there AND show it in its drawer (each list already knows how, per type)
  store.listCursor = null;
  store.registerListCursor = (c) => { store.listCursor = c; return () => { if(store.listCursor===c) store.listCursor = null; }; };
  store.listSwap = async (dir) => {
    const c = store.listCursor;
    if(!c) return;
    const rows = c.rows() || [];
    if(!rows.length) return;
    const i = Math.max(0, Math.min(rows.length - 1, c.index() + dir));
    if(i === c.index()) return;                       // already at the end — don't churn the drawer
    // The event/note drawers SNAPSHOT their entity and are remounted by :key, so swapping away
    // would silently bin unsaved edits. Tasks are safe (task-detail edits the store directly).
    if(store.isAnyDirty() && store.askConfirm){
      const ok = await store.askConfirm('Discard unsaved changes?');
      if(!ok) return;
    }
    store._leaveAsked = true;   // the list opens the item through a guarded opener: don't ask twice
    try { c.go(i); } finally { store._leaveAsked = false; }
  };
  // selectTask's guard for the event and note drawers: anything that replaces what an open drawer
  // shows (a link, a calendar chip, a search hit) goes through here, so unsaved edits warn first.
  store._leaveAsked = false;
  store.leaveDrawer = (go) => {
    if(store._leaveAsked || !store.isDrawerDirty() || !store.askConfirm) return go();
    return store.askConfirm('Discard unsaved changes?').then((ok) => { if(ok) return go(); });
  };

  // The mouse equivalent of listSwap: clicking a task (a list row, calendar chip, linked item,
  // search hit) opens it in the drawer. Same isAnyDirty() gate, so switching away from a task
  // that has unsaved work (e.g. a pending subtask draft) warns first. The guard is a no-op when
  // nothing is dirty, so ordinary opens stay instant; re-selecting the open task never prompts (t_0278).
  store.selectTask = (id) => {
    if(id === store.selectedTaskId){ store.detailOpen = true; return; }   // same task — not a navigation
    const apply = () => { store.selectedTaskId = id; store.detailOpen = true; };
    if(!store._leaveAsked && store.isAnyDirty() && store.askConfirm){
      store.askConfirm('Discard unsaved changes?').then((ok) => { if(ok) apply(); });
      return;
    }
    apply();
  };

  const applyView = (v) => {
    store.view = v; store.selectedTaskId = null; store.sidebarOpen = false;
    store.searchActive = false;   // switching views exits search (the term is kept for the next '/')
    store.healthFilter = null;    // and drops any project health-bar filter
    store.dayDetailOpen = false;  // and closes the calendar day-schedule drawer (calendar-only)
    store.displayOverride = null; // a grid/list toggle belongs to the view you toggled it on (e.1)
  };
  store.setView = (v) => {
    // isAnyDirty() (not just the single dirtyCheck slot) so switching views/apps warns about ANY
    // unsaved work — the notes-app editor AND every open drawer (task subtask draft, event, note).
    // dirtyCheck is already one of isAnyDirty()'s inputs, so this only widens coverage (t_0278).
    if(store.isAnyDirty() && store.askConfirm){
      store.askConfirm("Discard unsaved changes? You'll lose your edits.").then((ok)=>{
        if(ok){ store.dirtyCheck = null; applyView(v); }
      });
      return;
    }
    applyView(v);
  };
  // Open a saved view. WHICH SCREEN it lands on (audit a.7):
  //   1. `forceApp` wins — the app-switch callers (the app rail, #/tasks, toggleCalendar, boot)
  //      mean "go to THIS app", and must not be second-guessed by the rules below.
  //   2. else, if the view's types include the CURRENT app's own type, STAY WHERE YOU ARE. An
  //      "Everything" view opened from the Events nav keeps you in Events. This is the fix: the
  //      old code routed purely by type: tokens, so anything spanning >1 type fell into the
  //      tasks catch-all — even though the nav had offered it to you from Events/Notes.
  //   3. else, derive the app from the view's types (a single-type events/notes view opens on
  //      that app's native screen; anything else is a task/mixed query view).
  store.openQueryView = (sv, forceApp) => {
    const types = new Set();
    for(const t of Q.parse(sv.query||'').terms)
      if(t.field==='type' && !t.neg) String(t.value).split(',').map(s=>s.trim()).forEach(x=>{ if(x) types.add(x); });

    const derived = types.size===1 && types.has('event') ? 'events'
      : types.size===1 && types.has('note') ? 'notes'
      : 'tasks';
    const stay = !forceApp && types.has(store.nativeType());   // the view speaks this app's language
    const app = forceApp || (stay ? store.currentApp() : derived);

    if(app==='events') store.setView({ kind:'calendar', id:sv.id, title:sv.name, query:sv.query, calendarId:null });
    else if(app==='notes') store.setView({ kind:'notes', id:sv.id, title:sv.name, query:sv.query, folderId:null });
    else store.setView({ kind:'query', id:sv.id, title:sv.name, query:sv.query });
  };
  // ---- calendar (D2) ----
  // app home = all events / all notes (no category filter); a specific calendar/folder
  // narrows the screen to that category (calendarId/folderId on the view).
  // each app's query defaults to its own type: (so the builder reflects it and broadening
  // beyond that type trips the mixed-list); the calendar/folder narrowing rides on the
  // view's calendarId/folderId, separate from the query text.
  // the unfiltered events view. Its TITLE is the "all calendars" row's name when there is one
  // (e.10) — one line, and all 7 callers (the ✕ chip, deep-nav, switchApp, …) inherit it.
  store.openCalendar = () => {
    const all = store.allCalendars();
    store.setView({ kind:'calendar', id:'calendar', title:(all ? all.name : 'Calendar'), query:'type:event', calendarId:null });
  };
  store.openNotes = () => store.setView({ kind:'notes', id:'notes', title:'Notes', query:'type:note', folderId:null });
  store.openCalendarView = (c) => store.setView({ kind:'calendar', id:c.id, title:c.name, query:'type:event', calendarId:c.id });
  store.openFolderView = (f) => store.setView({ kind:'notes', id:f.id, title:f.name, query:'type:note', folderId:f.id });
  // the base directory needs its OWN view id: folderId:null is already "all notes" (openNotes),
  // so the root can't be addressed by null — it would be indistinguishable from the Notes home.
  store.openBaseFolder = () => {
    const r = store.rootFolder();
    if(r) store.setView({ kind:'notes', id:store.BASE_FID, title:r.name, query:'type:note', folderId:store.BASE_FID });
  };
  // the three right-hand detail drawers (task / event / note) share the right edge —
  // only one open at a time. Each opener closes the others first via closeDrawers().
  store.closeDrawers = () => { store.detailOpen = false; store.eventDetailOpen = false; store.noteDetailOpen = false; };
  store.showEvent = (ev) => { store.closeDrawers(); store.editingEvent = ev; store.eventDetailOpen = true; };
  store.editEvent = (ev) => store.leaveDrawer(() => store.showEvent(ev));
  // open a note's PEEK drawer (metadata + light body edit) in place — does NOT navigate
  // to the full /notes screen (that's `o`, via store.openNote → openNotes + pendingNoteId).
  store.openNoteDrawer = (id) => {
    if(store.noteDetailOpen && id === store.selectedNoteId) return;   // same note — not a navigation
    return store.leaveDrawer(() => { store.closeDrawers(); store.selectedNoteId = id; store.noteDetailOpen = true; });
  };
  store.openProjectView = (p) => {
    store.setView({ kind:'project', id:p.id, title:p.name, query:'' });
  };
  store.openLabelView = (l) => {
    store.setView({ kind:'query', id:'label_'+l.id, title:'#'+l.name, query:'label:'+Q.slug(l.name)+' status:open' });
  };

  // Flat, ordered list of every navigable sidebar row (views, then the project
  // tree respecting collapse, then labels) — used for keyboard navigation.
  store.sideItems = () => {
    const items = [];
    const ns = store.navSections || {};
    const kind = store.categoryKind();   // project | calendar | folder, by app
    // section headers are always navigable (so a collapsed section can be re-expanded)
    items.push({ kind:'head', section:'query', id:'head_query' });
    if(!ns.query) store.appQueries().forEach(sv => items.push({ kind:'query', id:sv.id, ref:sv }));
    // the category section swaps by app; calendars are flat, projects/folders nest
    items.push({ kind:'head', section:kind, id:'head_'+kind });
    if(!ns[kind]){
      // the base directory sits ABOVE the real folders (n.16). Its own kind, deliberately: the
      // sidebar's rename/delete/add-child/move verbs all fire on kind==='folder', so a distinct
      // kind makes them inert here by construction rather than by a guard someone can forget.
      if(kind==='folder'){ const r = store.rootFolder(); if(r) items.push({ kind:'baseFolder', id:r.id, ref:r }); }
      // the same shape for "all calendars" (e.10) — and the same reason for its own kind
      if(kind==='calendar'){ const a = store.allCalendars(); if(a) items.push({ kind:'allCalendars', id:a.id, ref:a }); }
      const walk = (node) => {
        items.push({ kind, id:node.id, ref:node });
        if(!node.collapsed) store.catChildren(kind, node.id).forEach(walk);
      };
      store.catRoots(kind).forEach(walk);
    }
    items.push({ kind:'head', section:'label', id:'head_label' });
    if(!ns.label) store.sortedLabels().forEach(l => items.push({ kind:'label', id:l.id, ref:l }));
    return items;
  };
  // Reorder helpers (m = move mode). Array order persists through the snapshot
  // round-trip (writeState re-inserts in order, readState returns insertion order).
  store.moveView = (sv, dir) => {            // dir: -1 up, +1 down
    const arr = store.savedQueries;
    const i = arr.indexOf(sv), j = i + dir;
    if(i<0 || j<0 || j>=arr.length) return;
    arr.splice(i,1); arr.splice(j,0,sv);
  };
  store.moveProject = (p, dir) => {          // swap with the prev/next sibling (same parent)
    const arr = store.projects;
    const sibs = arr.filter(x=>x.parentId===p.parentId);
    const target = sibs[sibs.indexOf(p) + dir];
    if(!target) return;
    const ia = arr.indexOf(p), ib = arr.indexOf(target);
    const tmp = arr[ia]; arr[ia] = arr[ib]; arr[ib] = tmp;
  };
  store.moveSubtask = (t, dir) => {          // swap with the prev/next sibling subtask (same parent)
    if(!t) return;
    const arr = store.tasks;
    const sibs = arr.filter(x=>x.parentId===t.parentId);
    const target = sibs[sibs.indexOf(t) + dir];
    if(!target) return;
    const ia = arr.indexOf(t), ib = arr.indexOf(target);
    const tmp = arr[ia]; arr[ia] = arr[ib]; arr[ib] = tmp;
  };
  store.openSideItem = (it) => {
    if(!it) return;
    if(it.kind==='query') store.openQueryView(it.ref);
    else if(it.kind==='project'||it.kind==='calendar'||it.kind==='folder') store.openCatView(it.kind, it.ref);
    else if(it.kind==='baseFolder') store.openBaseFolder();
    else if(it.kind==='allCalendars') store.openCalendar();   // clears the calendar filter (e.10)
    else if(it.kind==='label') store.openLabelView(it.ref);
  };

  // ---- draft task (audit e.6) --------------------------------------------------------------
  // `i` on the calendar used to call addTask() immediately, which PERSISTS a task titled
  // 'untitled' the moment you press the key — junk rows from a stray keystroke, and a detail
  // drawer sitting open on nothing. Instead the drawer opens on a DRAFT that lives OUTSIDE
  // store.tasks (so it never syncs, never shows in a list, and J/K can't land on it) and is
  // committed only when it has a name. Same rule the notes editor uses: nothing is written
  // until it's named.
  store.startDraftTask = (partial) => {
    const t = mk(uid('t'), partial.projectId || currentProjectId(), null, '', partial);
    store.draftTask = t;
    store.closeDrawers();
    store.selectedTaskId = t.id;
    store.detailOpen = true;
    return t;
  };
  store.commitDraftTask = () => {
    const t = store.draftTask;
    if(!t) return null;
    store.draftTask = null;
    store.tasks.push(t);          // now it's real — the autosave picks it up from here
    return t;
  };
  store.discardDraftTask = () => {
    if(!store.draftTask) return;
    const id = store.draftTask.id;
    store.draftTask = null;
    if(store.selectedTaskId === id) store.selectedTaskId = null;
  };
  store.addTask = (partial) => {
    const t = mk(uid('t'), partial.projectId || currentProjectId(), partial.parentId||null, partial.title||'untitled', partial);
    if(partial.rec) t.recurrence = partial.rec;
    store.tasks.push(t);
    return t;
  };
  function currentProjectId(){
    if(store.view.kind==='project') return store.view.id;
    return store.projects[0].id;
  }
  store.currentProjectId = currentProjectId;

  store.toggleDone = (t) => {
    t.done = !t.done;
    t.completedAt = t.done ? T(new Date()) : null;
    cascadeDone(t.id, t.done);   // t_0687: closing/reopening a parent cascades to its whole subtree
    // recurring: spawn next occurrence when completed
    if(t.done && t.recurrence){
      const nxt = Rec.next(t.recurrence, t.due || Rec.ymd(new Date()), t.due);
      if(nxt){
        const clone = mk(uid('t'), t.projectId, t.parentId, t.title, {
          due: Rec.ymd(nxt),
          reminder: shiftReminder(t, nxt),
          labels: [...t.labels], rec: t.recurrence, notes: t.notes, priority: t.priority, size: t.size,
        });
        store.tasks.push(clone);
        cloneSubtree(t.id, clone.id);   // regenerate the whole subtask subtree, fresh/unchecked
        store.toast('↻ next: '+Rec.ymd(nxt));
      }
    }
  };
  // t_0687: cascade a parent's done state to its whole subtask subtree (any depth), so
  // completing a parent auto-closes its children and reopening it reopens them. Mirrors the
  // completedAt convention in toggleDone; the diff-sync then persists each descendant's done.
  function cascadeDone(tid, done){
    for(const s of store.subtasks(tid)){
      if(done){
        // only close still-open children, so an already-done child keeps its completedAt
        // (faithful to the backend's `WHERE done=0` cascade in completeTask)
        if(!s.done){ s.done = true; s.completedAt = T(new Date()); }
      } else {
        s.done = false; s.completedAt = null;   // reopening a parent reopens the whole subtree
      }
      cascadeDone(s.id, done);   // walk the full subtree either way (open grandchildren too)
    }
  }
  // Recreate every descendant of `origParentId` under `newParentId`, reset to
  // unchecked (mk() defaults done:false / completedAt:null). Recurses to any depth,
  // so a recurring parent's checklist comes back fresh each occurrence.
  function cloneSubtree(origParentId, newParentId){
    for(const s of store.subtasks(origParentId)){
      const sc = mk(uid('t'), s.projectId, newParentId, s.title, {
        due: s.due, reminder: s.reminder, labels: [...s.labels],
        rec: s.recurrence, notes: s.notes, priority: s.priority, size: s.size,
      });
      store.tasks.push(sc);
      cloneSubtree(s.id, sc.id);
    }
  }
  function shiftReminder(t, nextDue){
    if(!t.reminder || !t.due) return null;
    // reminder is a 'YYYY-MM-DDTHH:MM' timestamp; preserve its time-of-day and
    // its day-offset from the due date across the recurrence.
    const remDate = t.reminder.slice(0,10);
    const time = t.reminder.length>10 ? t.reminder.slice(10) : ''; // 'THH:MM'
    const gap = Rec.daysBetween(Rec.parseYMD(t.due), Rec.parseYMD(remDate));
    return Rec.ymd(Rec.addDays(nextDue, gap)) + time;
  }

  store.addProject = (partial) => {
    const p = reactive({
      id: uid('p'), parentId: partial.parentId||null,
      name: partial.name||'new-project',
      color: partial.color||COLORS[0], glyph: partial.glyph||'●', collapsed:false,
      health: Array.isArray(partial.health) ? partial.health : [],
    });
    store.projects.push(p); return p;
  };
  store.addCalendar = (partial) => {
    const c = reactive({
      id: uid('c'), name: partial.name||'new-calendar',
      color: partial.color||COLORS[0], glyph: partial.glyph||'●',
    });
    store.calendars.push(c); return c;
  };
  store.addFolder = (partial) => {
    const f = reactive({
      id: uid('f'), parentId: partial.parentId||null,
      name: partial.name||'new-folder',
      color: partial.color||COLORS[0], glyph: partial.glyph||'●', collapsed:false,
    });
    store.folders.push(f); return f;
  };
  store.moveCalendar = (c, dir) => {            // flat list: swap with prev/next
    const arr = store.calendars;
    const i = arr.indexOf(c), j = i + dir;
    if(i<0 || j<0 || j>=arr.length) return;
    arr.splice(i,1); arr.splice(j,0,c);
  };
  store.moveFolder = (f, dir) => {              // swap with prev/next sibling (same parent)
    const arr = store.folders;
    const sibs = arr.filter(x=>x.parentId===f.parentId);
    const target = sibs[sibs.indexOf(f) + dir];
    if(!target) return;
    const ia = arr.indexOf(f), ib = arr.indexOf(target);
    const tmp = arr[ia]; arr[ia] = arr[ib]; arr[ib] = tmp;
  };
  // Deep-clone a project + every task/subtask, with fresh ids and remapped
  // parent/project refs. includeSubprojects (default true) also clones the whole
  // subproject subtree; false clones just this project + its own tasks, leaving the
  // copy without subprojects. Cloned tasks reset to open (mk defaults done:false);
  // due/reminder/recurrence/labels/notes/priority kept as-is.
  store.duplicateProject = (p, includeSubprojects=true) => {
    const projMap = new Map();   // old project id -> new project id
    const walk = (orig, newParentId, nameOverride) => {
      const np = store.addProject({ name: nameOverride || orig.name, color: orig.color, glyph: orig.glyph, parentId: newParentId });
      projMap.set(orig.id, np.id);
      if(includeSubprojects) store.childProjects(orig.id).forEach(c=>walk(c, np.id));   // subprojects keep their names
      return np;
    };
    // unique root name: "X (copy)", then add " copy" INSIDE the parens on each clash —
    // re-checked so a 3rd duplicate keeps going ("X (copy)", "X (copy copy)", "X (copy copy copy)"…).
    let inner = 'copy';
    let rootName = p.name + ' (' + inner + ')';
    while(store.projects.some(x=>x.name===rootName)){ inner += ' copy'; rootName = p.name + ' (' + inner + ')'; }
    const root = walk(p, p.parentId, rootName);
    const cloneTaskTree = (t, newProjectId, newParentId) => {
      const nt = store.addTask({ projectId:newProjectId, parentId:newParentId, title:t.title,
        due:t.due, reminder:t.reminder, labels:[...(t.labels||[])], rec:t.recurrence, notes:t.notes, priority:t.priority, size:t.size });
      store.subtasks(t.id).forEach(s=>cloneTaskTree(s, newProjectId, nt.id));   // subtasks share projectId
    };
    projMap.forEach((newPid, origPid) => {
      store.tasks.filter(t=>t.projectId===origPid && !t.parentId).forEach(rt=>cloneTaskTree(rt, newPid, null));
    });
    return root;
  };
  // shared duplicate UX (ProjectModal button + sidebar `u`): when the project has
  // subprojects, ask whether to copy them too (cancel / no / yes); then clone, open the
  // copy, and toast. Returns null if cancelled.
  store.duplicateProjectFlow = async (p) => {
    let includeSubs = true;
    if(store.childProjects(p.id).length){
      const choice = await store.askChoice('Also duplicate "'+p.name+'"\'s subprojects?');
      if(choice==='cancel') return null;
      includeSubs = (choice==='yes');
    }
    const dup = store.duplicateProject(p, includeSubs);
    store.openProjectView(dup);
    store.toast('⧉ duplicated');
    return dup;
  };

  store.saveQuery = (name, query, glyph, color, pinned) => {
    // a grid/list toggle in flight is pinned onto the new view; otherwise 'auto' (app infers) — e.1
    const display = store.displayOverride || 'auto';
    const sv = { id: uid('sv'), name, glyph: glyph || '◆', color: color || COLORS[0], query, system:false, pinned: !!pinned, display };
    store.savedQueries.push(sv);
    store.displayOverride = null;
    store.openQueryView(sv);
    return sv;
  };
  store.deleteQuery = (sv) => {
    const i = store.savedQueries.findIndex(x=>x.id===sv.id);
    if(i>=0) store.savedQueries.splice(i,1);
  };

  store.addLabel = (name) => {
    const clean = String(name||'').replace(/^#/,'').trim().toLowerCase();
    let lab = store.labels.find(l=>Q.slug(l.name)===Q.slug(clean));
    if(lab) return lab;
    lab = { id: uid('l'), name: clean };
    store.labels.push(lab); return lab;
  };
  // fold one label into another: reassign every task's id (dedupe) then drop the source
  store.mergeLabels = (fromId, toId) => {
    if(fromId===toId) return;
    store.tasks.forEach(t => {
      if(t.labels && t.labels.includes(fromId))
        t.labels = [...new Set(t.labels.map(id => id===fromId ? toId : id))];
    });
    const i = store.labels.findIndex(l => l.id===fromId);
    if(i>=0) store.labels.splice(i,1);
  };
  // delete a label: strip it from every task (the tasks stay), then drop the label
  store.deleteLabel = (id) => {
    store.tasks.forEach(t => {
      if(t.labels && t.labels.includes(id)) t.labels = t.labels.filter(x => x !== id);
    });
    const i = store.labels.findIndex(l => l.id===id);
    if(i>=0) store.labels.splice(i,1);
  };

  // ids are globally-unique UUIDs now, so there's no counter to reserve — the
  // old prefix_N collision bug can't happen. Kept as a no-op in case any caller
  // still invokes it (the hydrate path no longer does).
  store.reserveIds = () => {};

  window.store = store;

  // Apply a color theme by toggling data-theme on <html>; themes.css cascades
  // the new token set across the whole UI. Falsy / unknown -> default 'amber'.
  window.THEMES = ['amber','matrix','ice','paper','plasma','magenta'];
  window.applyTheme = (key) => {
    const t = window.THEMES.includes(key) ? key : 'amber';
    document.documentElement.setAttribute('data-theme', t);
  };
})();
