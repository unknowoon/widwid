export const meta = {
  name: 'transparent-border-fix',
  description: 'Diagnose and fix the visible square border/edge around the rounded transparent Tauri widget on Windows',
  phases: [
    { title: 'Investigate', detail: '3 agents: web artifacts, local config/CSS analysis, frameless-rounded best practice' },
    { title: 'Verify', detail: 'Adversarially verify the proposed fix actually works on Windows + WebView2' },
    { title: 'Synthesize', detail: 'Exact CSS/conf/measure changes to make' },
  ],
}

const GROUNDING = [
  'PROBLEM (user, Windows 11): the widget card has rounded corners (border-radius), but the window is "not fully transparent" so a border/edge/rectangle is visible around the rounded card. Want: only the rounded card visible, corners + surroundings fully transparent, no visible square edge/halo.',
  '',
  'STACK: Tauri v2 + WebView2 on Windows 11. Frameless always-on-top widget.',
  '',
  'CURRENT CONFIG (cc-usage-widget):',
  'tauri.conf.json main window: decorations=false, transparent=true, alwaysOnTop=true, skipTaskbar=true, shadow=false, resizable=false.',
  'styles.css .card: background = linear-gradient of two semi-transparent dark colors (alpha ~0.92); border = 1px solid (subtle); border-radius = 14px; box-shadow = 0 10px 30px rgba(0,0,0,0.45); width 100%; height auto.',
  'html,body: background transparent; overflow hidden; height 100%; width 100%; NO padding/margin.',
  'main.js: card is height:auto (sizes to content). The window is then resized to exactly card.getBoundingClientRect().height (which EXCLUDES the box-shadow, since shadow is painted outside the border box). So the window === the card box, leaving NO transparent margin around the card.',
  '',
  'LEADING HYPOTHESIS to test: because the window === card box, the card box-shadow (extends ~30px outside the card) gets clipped at the window edge, producing a hard rectangular dark edge; and there is no transparent margin so the rounded corners have no surrounding transparent area to reveal the desktop. Likely fix: give the card a transparent margin inside a larger window (e.g., body padding), keep transparent=true, and measure body (card+padding) for the window size so the shadow renders softly in the transparent margin and the window corners are fully transparent. Alternative: drop the box-shadow. Also confirm whether WebView2 has any residual 1px edge/whole-window-opacity quirk needing extra handling.',
].join('\n')

const FIND_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  properties: {
    summary: { type: 'string' },
    rootCauses: { type: 'array', items: { type: 'string' } },
    fixes: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        properties: {
          change: { type: 'string', description: 'exact CSS/conf/JS change' },
          why: { type: 'string' },
          confidence: { type: 'string', description: 'high|medium|low' },
        },
        required: ['change', 'why', 'confidence'],
      },
    },
    risks: { type: 'array', items: { type: 'string' } },
    sources: { type: 'array', items: { type: 'string' } },
    details: { type: 'string' },
  },
  required: ['summary', 'rootCauses', 'fixes', 'details'],
}

const VERDICT_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  properties: {
    verdict: { type: 'string', enum: ['confirmed', 'partly-correct', 'refuted', 'uncertain'] },
    evidence: { type: 'string' },
    correction: { type: 'string' },
  },
  required: ['verdict', 'evidence'],
}

phase('Investigate')

const finders = await parallel([
  () => agent(
    GROUNDING + '\n\n' +
    'YOU ARE: the web-artifacts researcher. Use WebSearch/WebFetch (ToolSearch "select:WebSearch,WebFetch").\n' +
    'Find documented causes + fixes for a VISIBLE border/edge/halo/black-or-white rectangle around a ROUNDED, transparent, decorations:false Tauri v2 window on WINDOWS with WebView2. Look at Tauri GitHub issues, wry/tao issues, and docs. Specifically address: (1) box-shadow on the root element being clipped at the window edge; (2) whether WebView2 fully supports per-pixel alpha / any residual opaque edge; (3) whether decorations:false on Windows still leaves a 1px frame or needs additional flags; (4) any tauri.conf or CSS recommendations (transparent margin, removing shadow, undecorated shadow:false). Give concrete, current fixes with sources.',
    { label: 'web-artifacts', phase: 'Investigate', schema: FIND_SCHEMA }
  ),

  () => agent(
    GROUNDING + '\n\n' +
    'YOU ARE: the local-config analyst. Read the actual files and pinpoint the cause:\n' +
    '- C:\\Users\\KOSCOM\\Documents\\workspace\\widwid\\cc-usage-widget\\src-tauri\\tauri.conf.json (window flags)\n' +
    '- C:\\Users\\KOSCOM\\Documents\\workspace\\widwid\\cc-usage-widget\\src\\styles.css (.card border/border-radius/box-shadow/background; html,body background; padding)\n' +
    '- C:\\Users\\KOSCOM\\Documents\\workspace\\widwid\\cc-usage-widget\\src\\main.js (applyLayout: how window height is measured/set — confirm it uses card.getBoundingClientRect().height which excludes box-shadow, leaving no transparent margin)\n' +
    'Confirm or refute the leading hypothesis (shadow clipped + no transparent margin because window===card box). Propose the EXACT minimal edits (which file, which lines, what new values) to make the surroundings fully transparent while keeping rounded corners (and ideally a soft shadow). Account for the dynamic window-fit measurement (it must include any new margin/padding + room for the shadow).',
    { label: 'local-analysis', phase: 'Investigate', schema: FIND_SCHEMA }
  ),

  () => agent(
    GROUNDING + '\n\n' +
    'YOU ARE: the frameless-rounded best-practice researcher. Use WebSearch/WebFetch + expertise.\n' +
    'What is the canonical CSS/window pattern for a frameless, transparent, rounded, always-on-top desktop widget with a soft drop shadow on Windows (Tauri/Electron alike)? Cover: a transparent margin/padding around the visible card so the shadow renders and corners reveal the desktop; how to size the window to include that margin; pitfalls (drag region over the transparent margin, click-through of the transparent area, hit-testing); whether to keep vs drop the shadow. Give a concrete recommended layout (body padding value, card sizing, measurement target) tailored to our case where the window is auto-fitted to content height.',
    { label: 'best-practice', phase: 'Investigate', schema: FIND_SCHEMA }
  ),
])

const web = finders[0]
const local = finders[1]
const best = finders[2]

phase('Verify')

const verdicts = await parallel([
  () => agent(
    'Adversarially verify this proposed fix for a visible square border around a rounded transparent Tauri v2 / WebView2 window on Windows: "add a transparent margin around the card (e.g., body padding ~16px), keep transparent=true and shadow=false, and size the window to include the padding + shadow room, so the box-shadow renders in the transparent margin and the window corners show the desktop." Use WebSearch/WebFetch. Will this actually remove the visible edge on WebView2/Windows, or is there a residual WebView2 limitation (opaque edge, hit-testing on the transparent margin, drag region issues)? If it will not fully work, state what does. Be skeptical.\n\nLeading local + web findings:\n' + JSON.stringify({ local: local && local.summary, web: web && web.summary }),
    { label: 'verify:margin-fix', phase: 'Verify', schema: VERDICT_SCHEMA }
  ),
])

phase('Synthesize')

const dossier = JSON.stringify({ web, local, best, verdicts: verdicts.filter(Boolean) }, null, 2)

const report = await agent(
  GROUNDING + '\n\n' +
  'YOU ARE: the lead engineer. Synthesize the dossier into a SHORT Korean markdown answer with the EXACT fix to apply:\n' +
  '1. 원인 (1-2 sentences).\n' +
  '2. 수정 (concrete edits): for each file (styles.css / tauri.conf.json / main.js) give the precise change (old -> new values), including how the dynamic window-height measurement must change (e.g., measure document.body including padding, or add room for the shadow). Account for: drag region must still work, the transparent margin must not break clicking/dragging, corners fully transparent, optional soft shadow kept.\n' +
  '3. 주의 (gotchas/risks) + any residual WebView2 limitation.\n' +
  'Prefer the minimal reliable fix. Be concrete and ready to implement.\n\n' +
  '=== DOSSIER ===\n' + dossier,
  { label: 'synthesize', phase: 'Synthesize' }
)

return { report: report, verdicts: verdicts.filter(Boolean) }
