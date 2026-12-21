import { expect, mock, test } from 'claude-code/testing'
import type { Engine, MockClock } from 'claude-code/testing'
import type { On } from 'claude-code'

import { checkView, describeCheck, describeContext, filterListing, filterMcpInstructions, filterToolNames, isMcpToolAllowed, listingAliases, listingNames, isKeyDeclined, parseArgs, parseAuthStatus, parseConfig, signInCommand, unmatchedNames } from './model'

const HOME = '/Users/tester'
const PATH = `${HOME}/.claude/personas.json`

const CONFIG = {
  personas: {
    dev: {
      description: 'coding',
      instructions: 'Write code. No email.',
      mcp: { allow: ['context7'] },
      skills: { deny: ['ops:*', 'gideon:gideon'] },
      agents: { deny: ['claude-code-guide'] },
    },
    mail: { mcp: { allow: ['claude.ai Gmail'] } },
  },
}

const SKILLS = [
  'The following skills are available:',
  '',
  '- agent-browser: Browser automation.',
  '- ops:grafana: Query Grafana.',
  '- claude-api: Reference for the Claude API.',
  'TRIGGER - read BEFORE opening the file.',
  '- gideon:gideon: Second brain.',
  '- convex:db-access (convex:convex-db-access): Query Convex.',
].join('\n')

const TOOLS = ['ArtifactData', 'mcp__context7__query-docs', 'mcp__claude_ai_Gmail__create_draft', 'WebFetch'].join('\n')

type World = {
  /** Sign-ins by CLAUDE_SECURESTORAGE_CONFIG_DIR value ('' for ~/.claude): their plan. */
  signIns: Record<string, string>
  /** The authMethod the auth status reports, when a setting or provider wins over every login folder. */
  authMethod?: string
  /** The text of ~/.claude.json. */
  globalConfig?: string
  envSets: { name: string; value?: string }[]
  written: Record<string, string>
  compacted: (string | undefined)[]
  /** How many times core ran /clear. */
  cleared: number
  status: (string | undefined)[]
  toasts: string[]
  messages: number
  env: Record<string, string>
  clock?: MockClock
  /** Where the persona file is; ~/.claude/personas.json when not given. */
  configPath?: string
  /** Why Claude Code refuses an env change, as its guard for Team accounts does. */
  envRefusal?: string
  /** The MCP tools the context carries, each with its server as /mcp names it. */
  mcpTools: { name: string; serverName: string; tokens?: number }[]
  /** The skills and custom agents the context lists, with their tokens. */
  skills: { name: string; tokens: number }[]
  agents: { agentType: string; tokens: number }[]
  /** Whether a surface draws a pane the mod opens, and the ids it opened. */
  isPlacingPanes: boolean
  panes: string[]
}

/** Everything beneath the plugin: the persona file, the environment, the session. */
function world(on: On, config: unknown = CONFIG, overrides: Partial<World> = {}): World {
  const w: World = { signIns: { '': 'max', [`${HOME}/.claude-work`]: 'team' }, envSets: [], written: {}, compacted: [], cleared: 0, status: [], toasts: [], messages: 4, env: {}, mcpTools: [{ name: 'mcp__claude_ai_Gmail__create_draft', serverName: 'claude.ai Gmail' }], skills: [], agents: [], isPlacingPanes: false, panes: [], ...overrides }
  w.clock = mock.clock(on)
  w.env = { HOME, ...w.env }
  const env: Record<string, string | undefined> = w.env
  on('env.get', (_$, e) => ({ value: env[e.name] }))
  on('env.set', (_$, e) => {
    if (w.envRefusal !== undefined) return { deny: w.envRefusal }
    env[e.name] = e.value
    w.envSets.push({ name: e.name, value: e.value })
    return { value: undefined }
  })
  const path = w.configPath ?? PATH
  on('fs.exists', (_$, e) => ({ value: e.path === path && config !== undefined }))
  on('fs.read', (_$, e) => {
    if (e.path === path && config !== undefined) return { value: JSON.stringify(config) }
    if (e.path === `${HOME}/.claude.json` && w.globalConfig !== undefined) return { value: w.globalConfig }
    return { deny: `ENOENT: ${e.path}` }
  })
  on('command.register', (_$, e) => ({ value: { command: e.name } }))
  on('process.run', (_$, e) => {
    const storage = e.init?.env?.CLAUDE_SECURESTORAGE_CONFIG_DIR
    const status = w.signIns[storage ?? '']
    const signIn = status === undefined ? { loggedIn: false } : { loggedIn: true, subscriptionType: status }
    const stdout = JSON.stringify({ ...signIn, authMethod: w.authMethod })
    return { value: { exitCode: 0, stdout, stderr: '', isStdoutTruncated: false, isStderrTruncated: false } }
  })
  on('ui.toast', (_$, e) => {
    w.toasts.push(e.text)
    return { value: undefined }
  })
  on('ui.status', (_$, e) => {
    w.status.push(e.text)
    return { value: undefined }
  })
  on('ui.invalidate', () => ({ value: undefined }))
  // The engine draws nothing in the band of its own.
  on('ui.render', () => ({ type: 'Box', props: {}, children: [] }))
  on('fs.write', (_$, e) => {
    w.written[e.path] = e.text
    return { value: undefined }
  })
  on('session.start', (_$, e) => ({ cwd: e.cwd }))
  on('session.end', (_$, e) => ({ sessionId: e.sessionId }))
  on('classic.SessionStart', () => ({}))
  on('session.usage', () => ({
    value: {
      context: {
        breakdown: {
          mcpTools: w.mcpTools.map(tool => ({ tokens: 0, ...tool, isLoaded: false })),
          skills: { skillFrontmatter: w.skills.map(skill => ({ ...skill, source: 'plugin' })) },
          agents: w.agents.map(agent => ({ ...agent, source: 'userSettings' })),
        },
      },
    } as never,
  }))
  on('ui.open', (_$, e) => {
    w.panes.push(e.id)
    return { value: { isPlaced: w.isPlacingPanes } as never }
  })
  on('session.messages', () => ({
    value: Array.from({ length: w.messages }, (_, i) => ({ role: i % 2 ? 'assistant' : 'user', text: 'hi', toolUses: [] })),
  }))
  on('session.compact', (_$, e) => {
    w.compacted.push(e.instructions)
    return { messages: [{ role: 'user', text: 'summary', toolUses: [] }] }
  })
  on('prompt.attachment', (_$, e) => ({ text: e.text }))
  on('tool.describe', (_$, e) => ({ description: e.description, isDeferred: e.isDeferred }))
  on('agent.offer', () => ({ isOffered: true }))
  on('command.run', (_$, e) => {
    if (e.command === 'clear') w.cleared += 1
    return { text: 'core ran it' }
  })
  on('prompt.compose', () => ({
    sections: [
      { id: 'intro', text: 'You are Claude Code.', scope: 'shared' },
      { id: 'mcp_instructions', text: '# MCP Server Instructions\n\n## claude.ai Gmail\nMail.\n\n## context7\nDocs.', scope: 'session' },
    ],
  }))
  return w
}

async function start($: Engine): Promise<void> {
  await $.session.start({ cwd: '/work', surface: 'terminal', isInteractive: true })
}

const persona = ($: Engine, args: string) =>
  $.command.run({
    command: 'persona',
    args,
    origin: { kind: 'composer' },
    presentation: { isFullscreen: true, columns: 120 },
  })

const BAND = {
  component: 'AbovePrompt',
  props: { hasSurvey: false, isWorking: false, maxRows: 10, bodyColumns: 100, scroll: { offset: 0, bodyRows: 9 }, view: {} },
} as const

/** The band above the prompt as one line, and the colors it is drawn in; undefined when the mod draws none. */
async function drawBand($: Engine) {
  const ui = await $.ui.mount({ plugin: 'persona', surface: 'terminal', ...BAND })
  const tree = await ui.drawn()
  await ui.unmount()
  const words: string[] = []
  const colors: unknown[] = []
  const walk = (node: unknown): void => {
    if (typeof node === 'string') return void words.push(node)
    if (typeof node !== 'object' || node === null) return
    const { props, children } = node as { props?: { color?: unknown }; children?: unknown[] }
    if (props?.color !== undefined) colors.push(props.color)
    children?.forEach(walk)
  }
  walk(tree)
  const text = words.join('').replace(/─/g, '').trim()
  return text === '' ? undefined : { text, colors }
}

const band = async ($: Engine) => (await drawBand($))?.text

const attachment = ($: Engine, type: string, text: string) =>
  $.prompt.attachment({ type, text, origin: { kind: 'engine' } })

const describeGmail = ($: Engine) =>
  $.tool.describe({
    tool: 'mcp__claude_ai_Gmail__create_draft',
    description: 'Drafts mail.',
    provider: { plugin: 'mcp:claude.ai Gmail', tier: 'user' },
  })

const offerAgent = ($: Engine, agent: string) =>
  $.agent.offer({ agent, description: '', source: 'built-in', provider: { plugin: 'engine', tier: 'core' } })

test('the model reads the persona file and its filters', () => {
  expect(parseConfig(JSON.stringify(CONFIG)).personas.dev?.mcp).toEqual({ allow: ['context7'], deny: undefined })
  expect(() => parseConfig('{"personas":{"off":{}}}')).toThrow(/reserved/)
  expect(() => parseConfig('{"personas":{"check":{}}}')).toThrow(/reserved: \/persona check runs a command/)
  expect(() => parseConfig('{"default":"x","personas":{}}')).toThrow(/not defined/)
  expect(isMcpToolAllowed({ allow: ['claude.ai Gmail'] }, 'mcp__claude_ai_Gmail__create_draft')).toBe(true)
  expect(isMcpToolAllowed({ allow: ['context7'] }, 'mcp__claude_ai_Gmail__create_draft')).toBe(false)
  expect(isMcpToolAllowed({ deny: ['plugin_*'] }, 'mcp__plugin_context7_context7__query-docs')).toBe(false)
  expect(parseArgs('')).toEqual({ kind: 'list' })
  expect(parseArgs('dev --keep')).toEqual({ kind: 'switch', name: 'dev', conversation: 'keep' })
  expect(parseArgs('dev --clear')).toEqual({ kind: 'switch', name: 'dev', conversation: 'clear' })
  expect(parseArgs('dev --clear --keep')).toEqual({ kind: 'switch', name: 'dev', conversation: 'keep' })
  expect(parseArgs('off')).toEqual({ kind: 'switch', name: null, conversation: 'compact' })
})

test('a skill listing loses hidden skills, wrapped description lines with them', () => {
  const kept = filterListing(SKILLS, name => !['ops:grafana', 'claude-api', 'convex:db-access'].includes(name))
  expect(kept).toBe(['The following skills are available:', '', '- agent-browser: Browser automation.', '- gideon:gideon: Second brain.'].join('\n'))
})

test('the MCP instructions keep only the servers a persona allows', () => {
  const text = '# MCP Server Instructions\n\nIntro.\n\n## claude.ai Gmail\nMail.\n\n## plugin:context7:context7\nDocs.'
  expect(filterMcpInstructions(text, { allow: ['claude.ai Gmail'] })).toBe('# MCP Server Instructions\n\nIntro.\n\n## claude.ai Gmail\nMail.\n')
  expect(filterMcpInstructions(text, { allow: ['nothing'] })).toBe(null)
})

test('with no persona active nothing is filtered', async ($, on) => {
  world(on)
  await start($)
  expect((await attachment($, 'skill_listing', SKILLS)).text).toBe(SKILLS)
  expect((await attachment($, 'deferred_tools_delta', TOOLS)).text).toBe(TOOLS)
  expect((await persona($, '')).text).toMatch(/No persona is active/)
})

test('/persona dev filters skills, MCP tools and agents, and compacts', async ($, on) => {
  const w = world(on)
  await start($)
  const switched = await persona($, 'dev')
  expect(switched.text).toBe('dev. Compacting the conversation for it...')
  expect(w.compacted).toEqual([])
  await w.clock?.advance(200)
  expect(w.compacted).toHaveLength(1)
  expect(w.toasts).toEqual(['dev: conversation compacted.'])
  expect(w.compacted[0]).toMatch(/"dev" persona \(coding\)/)
  expect(await band($)).toBe('dev persona')

  const skills = (await attachment($, 'skill_listing', SKILLS)).text ?? ''
  expect(skills).toMatch(/agent-browser/)
  expect(skills).not.toMatch(/ops:grafana|gideon:gideon/)

  expect((await attachment($, 'deferred_tools_delta', TOOLS)).text).toBe(
    ['ArtifactData', 'mcp__context7__query-docs', 'WebFetch'].join('\n'),
  )

  expect((await describeGmail($)).isDeferred).toBe(true)

  expect((await offerAgent($, 'claude-code-guide')).isOffered).toBe(false)
  expect((await offerAgent($, 'Explore')).isOffered).toBe(true)
})

test('--keep switches without compacting; off clears the filters', async ($, on) => {
  const w = world(on)
  await start($)
  expect((await persona($, 'mail --keep')).text).toBe('mail (conversation kept).')
  await w.clock?.advance(200)
  expect(w.compacted).toEqual([])
  expect((await attachment($, 'deferred_tools_delta', TOOLS)).text).toBe(
    ['ArtifactData', 'mcp__claude_ai_Gmail__create_draft', 'WebFetch'].join('\n'),
  )
  await persona($, 'off')
  expect((await attachment($, 'deferred_tools_delta', TOOLS)).text).toBe(TOOLS)
  expect(await band($)).toBe(undefined)
})

test('--clear switches and clears instead of compacting', async ($, on) => {
  const clear = clearing($, on)
  const w = world(on)
  await start($)
  expect((await persona($, 'dev --clear')).text).toBe('dev. Clearing the conversation for it...')
  expect(w.cleared).toBe(0)
  await w.clock?.advance(200)
  expect(w.cleared).toBe(1)
  expect(w.compacted).toEqual([])
  expect(w.toasts).toEqual(['dev: conversation cleared.'])
  await clear(w) // what the engine does on the clear clearFor ran
  expect(await band($)).toBe('dev persona')
})

/**
 * A /clear as the engine runs it: session.end, then the new session id starts
 * $.state over, with no session.start. The classic SessionStart hook is left
 * out: on Team/Enterprise logins the managed sec-default guard holds it back.
 * Returns the clear; its hooks go in before the test's first call on $.
 */
function clearing($: Engine, on: On, slowMs = 0): (w: World) => Promise<void> {
  let isCleared = false
  const written = new Set<string>()
  on('state.get', (_$, e, next) =>
    e.plugin === 'persona' && isCleared && !written.has(e.key) ? { value: { value: undefined, version: 0 } } : next(e),
  )
  on('state.set', (_$, e, next) => (isCleared && written.add(e.key), next(e)))
  on('session.id', () => ({ value: isCleared ? 's2' : 's1' }))
  return async w => {
    await $.session.end({ reason: 'clear', sessionId: 's1', resume: { id: 's1' } })
    if (slowMs > 0) await w.clock?.advance(slowMs) // the new session id is late
    isCleared = true
    await w.clock?.advance(slowMs > 0 ? 2_000 : 200)
  }
}

test('a /clear keeps the persona, the login and the band', async ($, on) => {
  const clear = clearing($, on)
  const w = world(on, { ...LOGINS, default: 'dev' })
  await start($)
  await persona($, 'mail --keep')
  await persona($, 'login work')
  expect(await band($)).toBe('mail persona · work login')
  await clear(w)
  expect(await band($)).toBe('mail persona · work login')
})

test('a slow /clear still keeps the persona and the login', async ($, on) => {
  const clear = clearing($, on, 30_000)
  const w = world(on, { ...LOGINS, default: 'dev' })
  await start($)
  await persona($, 'mail --keep')
  await persona($, 'login work')
  await clear(w)
  expect(await band($)).toBe('mail persona · work login')
})

test('a /clear before any switch keeps the default persona', async ($, on) => {
  const clear = clearing($, on)
  const w = world(on, { ...CONFIG, default: 'dev' })
  await start($)
  await clear(w)
  expect(await band($)).toBe('dev persona')
})

test('a later switch cancels the clear an earlier one asked for', async ($, on) => {
  const w = world(on)
  await start($)
  await persona($, 'dev --clear')
  await persona($, 'mail --keep')
  await w.clock?.advance(200)
  expect(w.cleared).toBe(0)
})

test('a short conversation is not compacted, and an unknown persona is refused', async ($, on) => {
  const w = world(on, CONFIG, { messages: 1 })
  await start($)
  expect((await persona($, 'dev')).text).toBe('dev. Nothing to compact yet.')
  expect(w.compacted).toEqual([])
  expect((await persona($, 'nope')).text).toMatch(/No persona "nope"/)
})

test('CLAUDE_PERSONA picks the persona a session starts with', async ($, on) => {
  const w = world(on, CONFIG, { env: { CLAUDE_PERSONA: 'mail' } })
  await start($)
  expect(await band($)).toBe('mail persona')
})

test('a broken persona file is reported, and filters nothing', async ($, on) => {
  world(on, { personas: [] })
  await start($)
  expect((await persona($, '')).text).toMatch(/personas\.json: expected/)
  expect((await attachment($, 'skill_listing', SKILLS)).text).toBe(SKILLS)
})

test('the system prompt gets the persona instructions and loses hidden MCP servers', async ($, on) => {
  world(on)
  await start($)
  await persona($, 'dev --keep')
  const { sections } = await $.prompt.compose({ model: 'claude-opus-5-5', promptModel: 'claude-opus-5-5', surfaces: ['terminal'], tools: [], outputStyle: null, traits: [] })
  expect(sections.map(section => section.id)).toEqual(['intro', 'mcp_instructions', 'persona:instructions'])
  expect(sections[1]?.text).toBe('# MCP Server Instructions\n\n## context7\nDocs.')
  expect(sections[2]).toEqual({ id: 'persona:instructions', text: '# Persona: dev\n\nWrite code. No email.', scope: 'session' })
})

test('MCP instructions inside a longer text lose hidden servers and keep what follows', () => {
  const text = 'Before.\n\n# MCP Server Instructions\n\n## claude.ai Gmail\nMail.\n\n## context7\nDocs.\n\n# Environment\nmacOS.'
  expect(filterMcpInstructions(text, { allow: ['context7'] })).toBe(
    'Before.\n\n# MCP Server Instructions\n\n## context7\nDocs.\n\n# Environment\nmacOS.',
  )
  expect(filterMcpInstructions(text, { allow: [] })).toBe('Before.\n\n# Environment\nmacOS.')
})

test('an MCP instructions attachment is filtered, and /persona debug counts what was removed', async ($, on) => {
  world(on)
  await start($)
  await persona($, 'dev --keep')
  const text = '# MCP Server Instructions\n\n## claude.ai Gmail\nMail mail mail.\n\n## context7\nDocs.'
  expect((await attachment($, 'mcp_instructions_delta', text)).text).toBe('# MCP Server Instructions\n\n## context7\nDocs.')
  const report = (await persona($, 'debug')).text ?? ''
  expect(report).toMatch(/Active: dev/)
  expect(report).toMatch(/mcp_instructions_delta: ~\d+ -> ~\d+ tokens/)
})

test('/persona dump writes the tools, system prompt and conversation the last request carried', async ($, on) => {
  const w = world(on)
  await start($)
  await persona($, 'dev --keep')
  await $.prompt.compose({ model: 'claude-opus-5-5', promptModel: 'claude-opus-5-5', surfaces: ['terminal'], tools: ['Bash', 'mcp__context7__query-docs'], outputStyle: null, traits: [] })
  expect((await persona($, 'dump')).text).toBe('Wrote what the last request carried to /Users/tester/.claude/persona-dump.txt.')
  const text = w.written['/Users/tester/.claude/persona-dump.txt'] ?? ''
  expect(text).toMatch(/# persona: dev/)
  expect(text).toMatch(/mcp__context7__query-docs/)
  expect(text).toMatch(/## \[persona:instructions\]/)
  expect(text).not.toMatch(/claude\.ai Gmail/)
})

test('a tool list loses its heading once no name is left under it', () => {
  const text = 'The following tools just became available and are ready to use:\nmcp__gmail__send\n\nThe following deferred tools are now available via ToolSearch:\nWebFetch\nmcp__gmail__draft'
  expect(filterToolNames(text, () => false)).toBe('\nThe following deferred tools are now available via ToolSearch:\nWebFetch')
})

test('ToolSearch never returns a hidden tool, and a select of one is refused', async ($, on) => {
  world(on)
  on('tool.call', { tool: 'ToolSearch' }, (_$, e) => ({
    result: {
      query: e.tool === 'ToolSearch' ? e.query : '',
      total_deferred_tools: 9,
      matches: ['mcp__plugin_context7_context7__query-docs', 'WebFetch', 'mcp__claude_ai_Gmail__send', 'WebSearch'],
    },
  }))
  await start($)
  await persona($, 'mail --keep')
  const found = await $.tool.call({ tool: 'ToolSearch', query: 'docs', max_results: 2 })
  expect(found.deny).toBe(undefined)
  expect((found.result as { matches: string[] }).matches).toEqual(['WebFetch', 'mcp__claude_ai_Gmail__send'])
  const selected = await $.tool.call({ tool: 'ToolSearch', query: 'select:mcp__plugin_context7_context7__query-docs', max_results: 5 })
  expect(selected.deny).toMatch(/does not use those tools/)
})

test('a quiet skill is left out of the listing but can still be called; a hidden one cannot', async ($, on) => {
  const config = {
    personas: {
      think: { skills: { allow: ['grilling'], quiet: ['gideon:mark-valuable-session'] } },
    },
  }
  world(on, config)
  on('tool.call', { tool: 'Skill' }, () => ({ result: { success: true, commandName: 'ran' } }))
  await start($)
  await persona($, 'think --keep')
  const listing = '- grilling: Grill.\n- gideon:mark-valuable-session: Mark.\n- agent-browser: Browse.'
  expect((await attachment($, 'skill_listing', listing)).text).toBe('- grilling: Grill.')
  expect((await $.tool.call({ tool: 'Skill', skill: 'gideon:mark-valuable-session' })).deny).toBe(undefined)
  expect((await $.tool.call({ tool: 'Skill', skill: 'grilling' })).deny).toBe(undefined)
  expect((await $.tool.call({ tool: 'Skill', skill: 'agent-browser' })).deny).toMatch(/does not use the agent-browser skill/)
})

const LOGINS = { ...CONFIG, logins: { personal: '~/.claude', work: '~/.claude-work' } }

test('/persona login moves the requests to another login and back', async ($, on) => {
  const w = world(on, LOGINS)
  await start($)
  expect(await band($)).toBe('personal login')
  expect((await persona($, 'login')).text).toMatch(/\* personal - ~\/.claude\n {2}work - ~\/.claude-work/)
  expect((await persona($, 'login work')).text).toBe("work login (team): the next request uses ~/.claude-work's sign-in. claude.ai connectors change account up to a minute later.")
  expect(w.envSets.at(-1)).toEqual({ name: 'CLAUDE_SECURESTORAGE_CONFIG_DIR', value: `${HOME}/.claude-work` })
  expect(await band($)).toBe('work login')
  await persona($, 'dev --keep')
  expect(await band($)).toBe('dev persona · work login')
  await persona($, 'login personal')
  expect(w.envSets.at(-1)).toEqual({ name: 'CLAUDE_SECURESTORAGE_CONFIG_DIR', value: '' })
  expect((await persona($, 'login nope')).text).toMatch(/No login "nope"/)
})

test('a work session reads its own personas.json and starts on the work login', async ($, on) => {
  const w = world(on, LOGINS, { env: { CLAUDE_CONFIG_DIR: `${HOME}/.claude-work` }, configPath: `${HOME}/.claude-work/personas.json` })
  await start($)
  expect(await band($)).toBe('work login')
  expect((await persona($, '')).text).toMatch(/\.claude-work\/personas\.json/)
})

test('a login with no sign-in is refused, and the session stays where it was', async ($, on) => {
  const config = { ...LOGINS, logins: { ...LOGINS.logins, test: '~/.claude-test' } }
  const w = world(on, config)
  await start($)
  const reply = (await persona($, 'login test')).text ?? ''
  expect(reply).toMatch(/~\/.claude-test has no sign-in\. The session stays on the personal login\./)
  expect(reply).toContain(`env -u CLAUDE_SECURESTORAGE_CONFIG_DIR CLAUDE_CONFIG_DIR=${HOME}/.claude-test claude auth login`)
  expect(w.envSets).toEqual([])
  expect(await band($)).toBe('personal login')
})

test('the band draws the persona and the login in the colors the file gives', async ($, on) => {
  const config = {
    ...LOGINS,
    personas: { ...LOGINS.personas, dev: { ...LOGINS.personas.dev, color: 'cyan' } },
    logins: { personal: '~/.claude', work: { folder: '~/.claude-work', color: '#ff8800' } },
  }
  world(on, config)
  await start($)
  expect(await drawBand($)).toEqual({ text: 'personal login', colors: ['suggestion'] })
  await persona($, 'dev --keep')
  await persona($, 'login work')
  expect(await drawBand($)).toEqual({ text: 'dev persona · work login', colors: ['cyan', '#ff8800'] })
  await persona($, 'mail --keep')
  expect((await drawBand($))?.colors[0]).toBe('claude')
  expect(() => parseConfig(JSON.stringify({ ...config, logins: { work: { color: 'red' } } }))).toThrow(/config folder/)
})

test('a login switch Claude Code refuses is reported, and the session stays where it was', async ($, on) => {
  const w = world(on, LOGINS, { envRefusal: 'env (managed): CLAUDE_SECURESTORAGE_CONFIG_DIR is not for plugins outside policy to change' })
  await start($)
  expect((await persona($, 'login work')).text).toMatch(/Could not switch to the work login\. On a Team or Enterprise login/)
  expect(await band($)).toBe('personal login')
  expect(w.envSets).toEqual([])
})

for (const name of ['CLAUDE_CODE_OAUTH_TOKEN', 'ANTHROPIC_AUTH_TOKEN', 'ANTHROPIC_API_KEY']) {
  test(`a login switch is refused when the session has ${name}, which the auth status does not show`, async ($, on) => {
    const w = world(on, LOGINS, { env: { [name]: 'secret' } })
    await start($)
    for (const login of ['work', 'personal']) {
      const reply = (await persona($, `login ${login}`)).text
      expect(reply).toContain(`Could not switch to the ${login} login. This session signs in with`)
      expect(reply).toContain(name)
    }
    expect(w.envSets).toEqual([])
    const list = (await persona($, 'login')).text
    expect(list).not.toContain('*')
    expect(list).toContain(name)
    await persona($, 'dev --keep')
    expect(await band($)).toBe(`dev persona · ${name === 'ANTHROPIC_API_KEY' ? 'API key' : 'token'} login`)
  })
}

test('a login the session switched to is not put back while a token is set', async ($, on) => {
  const w = world(on, LOGINS)
  await start($)
  await persona($, 'login work')
  w.env.CLAUDE_CODE_OAUTH_TOKEN = 'secret'
  const before = w.envSets.length
  await start($)
  expect(w.envSets.length).toBe(before)
  expect(await band($)).toBe('token login')
})

test('the band names the account of a token from CLAUDE_PERSONA_LOGIN, in that login\'s color', async ($, on) => {
  const config = { ...LOGINS, logins: { personal: '~/.claude', work: { folder: '~/.claude-work', color: '#ff8800' } } }
  world(on, config, { env: { CLAUDE_CODE_OAUTH_TOKEN: 'secret', CLAUDE_PERSONA_LOGIN: 'work' } })
  await start($)
  expect(await drawBand($)).toEqual({ text: 'work token login', colors: ['#ff8800'] })
})

test('a blank CLAUDE_PERSONA_LOGIN leaves the token unnamed', async ($, on) => {
  world(on, LOGINS, { env: { CLAUDE_CODE_OAUTH_TOKEN: 'secret', CLAUDE_PERSONA_LOGIN: ' ' } })
  await start($)
  expect(await band($)).toBe('token login')
})

test('a login switch is refused when the auth status reports apiKeyHelper', async ($, on) => {
  const w = world(on, LOGINS, { authMethod: 'api_key_helper' })
  await start($)
  expect((await persona($, 'login work')).text).toMatch(/signs in with the apiKeyHelper setting/)
  expect(w.envSets).toEqual([])
})

for (const name of ['CLAUDE_CODE_OAUTH_TOKEN', 'ANTHROPIC_AUTH_TOKEN']) {
  test(`a blank ${name} does not stop a login switch`, async ($, on) => {
    world(on, LOGINS, { env: { [name]: ' ' } })
    await start($)
    expect((await persona($, 'login work')).text).toMatch(/^work login \(team\)/)
  })
}

for (const [where, env] of [['unset', {}], ['empty', { CLAUDE_CONFIG_DIR: '' }]] as const) {
  test(`an API key the person declined does not stop a login switch, with CLAUDE_CONFIG_DIR ${where}`, async ($, on) => {
    const key = 'sk-ant-0123456789-0123456789'
    const globalConfig = JSON.stringify({ customApiKeyResponses: { approved: [], rejected: [key.slice(-20)] } })
    world(on, LOGINS, { env: { ANTHROPIC_API_KEY: key, ...env }, globalConfig })
    await start($)
    expect((await persona($, 'login work')).text).toMatch(/^work login \(team\)/)
  })
}

test('the auth status and the stored key answers are read', () => {
  const override = (authMethod: string) => parseAuthStatus(JSON.stringify({ loggedIn: true, authMethod }))?.override
  expect(override('claude.ai')).toBe(undefined)
  expect(override('api_key')).toBe(undefined)
  expect(override('third_party')).toMatch(/third-party/)
  expect(isKeyDeclined('not json', 'key')).toBe(false)
  expect(isKeyDeclined('{"customApiKeyResponses":{"approved":["key"]}}', 'key')).toBe(false)
})

test('a deny on any possible server hides the tool, and server names match in either spelling', () => {
  expect(isMcpToolAllowed({ deny: ['blocked'] }, 'mcp__blocked__read__file')).toBe(false)
  expect(isMcpToolAllowed({ deny: ['blocked'] }, 'mcp__other__read__file')).toBe(true)
  expect(isMcpToolAllowed({ allow: ['foo'], deny: ['foo__bar'] }, 'mcp__foo__bar__x')).toBe(false)
  const text = '# MCP Server Instructions\n\n## claude.ai Gmail\nMail.\n\n## context7\nDocs.'
  expect(filterMcpInstructions(text, { deny: ['claude.ai Gmail'] })).toBe('# MCP Server Instructions\n\n## context7\nDocs.')
  expect(filterMcpInstructions(text, { deny: ['claude_ai_Gmail'] })).toBe('# MCP Server Instructions\n\n## context7\nDocs.')
})

test('the sign-in command clears a login a per-folder setup exported, and quotes the folder', () => {
  expect(signInCommand('')).toBe('env -u CLAUDE_CONFIG_DIR -u CLAUDE_SECURESTORAGE_CONFIG_DIR claude auth login')
  expect(signInCommand("/Users/a b/.claude-x")).toBe("env -u CLAUDE_SECURESTORAGE_CONFIG_DIR CLAUDE_CONFIG_DIR='/Users/a b/.claude-x' claude auth login")
})

test('ToolSearch searches a wider window when hidden tools fill the first one', async ($, on) => {
  world(on)
  const windows: number[] = []
  on('tool.call', { tool: 'ToolSearch' }, (_$, e) => {
    const size = e.tool === 'ToolSearch' ? e.max_results : 0
    windows.push(size)
    const hidden = Array.from({ length: 20 }, (_, i) => `mcp__claude_ai_Gmail__t${i}`)
    return { result: { query: 'mail', total_deferred_tools: 21, matches: [...hidden, 'mcp__context7__send'].slice(0, size) } }
  })
  await start($)
  await persona($, 'dev --keep')
  const found = await $.tool.call({ tool: 'ToolSearch', query: 'mail', max_results: 5 })
  expect((found.result as { matches: string[] }).matches).toEqual(['mcp__context7__send'])
  expect(windows).toEqual([15, 60])
})

test('a switch made before a pending compaction runs cancels it', async ($, on) => {
  const w = world(on)
  await start($)
  await persona($, 'dev')
  await persona($, 'mail --keep')
  await w.clock?.advance(200)
  expect(w.compacted).toEqual([])
})

test('the server the engine names for a tool decides, not the tool name', async ($, on) => {
  const config = { personas: { foo: { mcp: { allow: ['foo'] } } } }
  world(on, config)
  on('tool.call', { tool: /^mcp__/ }, () => ({ result: 'ran' }))
  await start($)
  await persona($, 'foo --keep')
  const tool = 'mcp__foo__bar__read'
  const described = await $.tool.describe({ tool, description: '', provider: { plugin: 'mcp:foo__bar', tier: 'user' } })
  expect(described.isDeferred).toBe(true)
  expect((await $.tool.call({ tool, input: {} } as never)).deny).toMatch(/does not use/)
  expect(isMcpToolAllowed({ allow: ['foo'] }, tool)).toBe(true)
  expect(isMcpToolAllowed({ allow: ['foo'] }, tool, 'foo__bar')).toBe(false)
})

test('a plugin\'s MCP server is checked by its /mcp name', async ($, on) => {
  const tool = 'mcp__plugin_context7_context7__query-docs'
  const config = { personas: { dev: { mcp: { allow: ['plugin:context7:context7'] } } } }
  world(on, config, { mcpTools: [{ name: tool, serverName: 'plugin:context7:context7' }] })
  await start($)
  await persona($, 'dev --keep')
  const described = await $.tool.describe({ tool, description: '', provider: { plugin: 'context7@context7-marketplace', tier: 'user' } })
  expect(described.isDeferred).not.toBe(true)
  const check = await persona($, 'check')
  expect(check.text).toMatch(/MCP servers \(1\): plugin:context7:context7/)
  expect(check.text).toMatch(/Every checked filter name in .* matches something/)
})

test('filter names that match nothing seen are flagged; a kind with nothing seen is not checked', () => {
  const config = parseConfig(JSON.stringify(CONFIG))
  expect(listingNames(SKILLS)).toEqual(['agent-browser', 'ops:grafana', 'claude-api', 'gideon:gideon', 'convex:db-access'])
  const known = { mcp: ['claude.ai Gmail'], skills: listingNames(SKILLS), agents: [] }
  expect(unmatchedNames(config, known)).toEqual(['dev.mcp.allow: "context7"'])
  const partial = describeCheck(parseConfig(JSON.stringify({ personas: { dev: { mcp: { allow: ['context7'] } } } })), { mcp: ['context7'], skills: [], agents: [] }, PATH)
  expect(partial).toMatch(/Not checked, as none were seen yet: Skills, Agent types\./)
  expect(partial).toMatch(/Every checked filter name in .* matches something, but the check is not complete\./)
  expect(unmatchedNames(config, { mcp: ['context7', 'claude_ai_Gmail'], skills: ['agent-browser'], agents: ['Explore'] })).toEqual([
    'dev.skills.deny: "ops:*"',
    'dev.skills.deny: "gideon:gideon"',
    'dev.agents.deny: "claude-code-guide"',
  ])
})

test('/persona check lists the names seen under a persona, hidden ones too, and tells the model', async ($, on) => {
  world(on)
  await start($)
  await persona($, 'dev --keep')
  await attachment($, 'skill_listing', SKILLS)
  await offerAgent($, 'claude-code-guide')
  const checked = await persona($, 'check')
  expect(checked.text).toMatch(/MCP servers \(1\): claude\.ai Gmail/)
  expect(checked.text).toMatch(/Skills \(5\): agent-browser, claude-api, convex:db-access, gideon:gideon, ops:grafana/)
  expect(checked.text).toMatch(/Agent types \(1\): claude-code-guide/)
  expect(checked.text).toMatch(/match nothing:\n  dev\.mcp\.allow: "context7"/)
  expect(checked.text).toContain(checked.context?.[0])
  expect(checked.text).toMatch(/^dev persona: hides/)
})

const LISTS = {
  mcpTools: [
    { name: 'mcp__claude_ai_Gmail__create_draft', serverName: 'claude.ai Gmail', tokens: 900 },
    { name: 'mcp__claude_ai_Gmail__search', serverName: 'claude.ai Gmail', tokens: 600 },
    { name: 'mcp__context7__query-docs', serverName: 'context7', tokens: 400 },
  ],
  skills: [
    { name: 'agent-browser', tokens: 120 },
    { name: 'ops:grafana', tokens: 300 },
    { name: 'convex:convex-db-access', tokens: 80 },
  ],
  agents: [{ agentType: 'reviewer', tokens: 50 }],
}

test('the check view marks each name as the persona treats it, by tokens, most first', () => {
  const config = parseConfig(JSON.stringify({ personas: { dev: { mcp: { allow: ['context7'] }, skills: { deny: ['ops:*'], quiet: ['agent-browser'] } } } }))
  const known = { mcp: ['claude.ai Gmail', 'context7'], skills: ['agent-browser', 'ops:grafana'], agents: ['reviewer'] }
  const view = checkView(config, 'dev', LISTS, known, PATH)
  expect(view.groups.map(group => group.rows.map(row => `${row.mark} ${row.tokens} ${row.name}`))).toEqual([
    ['hidden 1500 claude.ai Gmail', 'kept 400 context7'],
    ['hidden 300 ops:grafana', 'quiet 120 agent-browser', 'kept 80 convex:convex-db-access'],
    ['kept 50 reviewer'],
  ])
  expect([view.total, view.hidden]).toEqual([2450, 1920])
  const none = checkView(config, null, LISTS, known, PATH)
  expect([none.total, none.hidden]).toEqual([2450, 0])
  expect(listingAliases(SKILLS)).toEqual([['convex:convex-db-access', 'convex:db-access']])
  // A quiet name stays callable under a deny that matches it too.
  const quiet = parseConfig(JSON.stringify({ personas: { dev: { skills: { deny: ['*'], quiet: ['agent-browser'] } } } }))
  const marks = checkView(quiet, 'dev', LISTS, known, PATH).groups[1]?.rows.map(row => `${row.mark} ${row.name}`)
  expect(marks).toEqual(['hidden ops:grafana', 'quiet agent-browser', 'hidden convex:convex-db-access'])
})

/** Every string a drawn tree holds, one per line where the tree breaks lines. */
function drawnText(node: unknown): string {
  if (typeof node === 'string') return node
  if (typeof node !== 'object' || node === null) return ''
  const { type, props, children } = node as { type?: string; props?: { flexDirection?: string }; children?: unknown[] }
  const parts = (children ?? []).map(drawnText)
  return type === 'Box' && props?.flexDirection === 'column' ? parts.join('\n') : parts.join('')
}

test('/persona check opens a pane that draws each kind by tokens, and the names that match nothing', async ($, on) => {
  const w = world(on, CONFIG, { isPlacingPanes: true, mcpTools: [...LISTS.mcpTools], skills: LISTS.skills, agents: LISTS.agents })
  await start($)
  await persona($, 'dev --keep')
  await attachment($, 'skill_listing', SKILLS)
  const checked = await persona($, 'check')
  expect(w.panes).toEqual(['persona-check'])
  expect(checked.text).toBe('Persona check pane opened.')
  expect(checked.context?.[0]).toMatch(/^Names this session has seen/)
  const ui = await $.ui.mount({
    plugin: 'persona',
    surface: 'terminal',
    component: 'Pane',
    requestId: 'persona-check',
    props: { title: 'Persona check', isFocused: false, bodyColumns: 60, placement: 'dock', scroll: { offset: 0, bodyRows: 40 }, view: {} },
  })
  const text = drawnText(await ui.drawn())
  await ui.unmount()
  expect(text).toMatch(/dev persona · hides ~1\.8k of ~2\.5k tokens/)
  expect(text).toMatch(/MCP servers \(2\)\n  ✗   1\.5k  claude\.ai Gmail\n  ✓    400  context7/)
  // The context counts a skill under its full name; the pane shows the name filters take.
  expect(text).toMatch(/Skills \(3\)\n  ✗    300  ops:grafana\n  ✓    120  agent-browser\n  ✓     80  convex:db-access/)
  expect(text).toMatch(/Agent types \(1\)\n  ✓     50  reviewer/)
  expect(text).toMatch(/Not checked, as none were seen yet: Agent types\./)
  expect(text).toMatch(/Every checked filter name in .* matches something, but the check is not complete\./)
})

test('the /context section counts the tokens saved and names what is hidden', () => {
  const persona = parseConfig(JSON.stringify(CONFIG)).personas.dev ?? {}
  const known = { mcp: [], skills: ['agent-browser', 'ops:grafana', 'gideon:gideon'], agents: ['Explore', 'claude-code-guide'] }
  const mcpTools = [{ serverName: 'claude.ai Gmail' }, { serverName: 'claude.ai Gmail' }, { serverName: 'context7' }]
  expect(describeContext('dev', persona, known, mcpTools, { skills: 16_800, mcp: 2_000 })).toBe(
    [
      'dev persona saves ~4.7k tokens. The counts above are from before it filters skills and MCP servers.',
      '  Skills: ~4.2k saved. 1 shown, 2 hidden, 0 quiet.',
      '    Hidden: gideon:gideon, ops:grafana',
      '  MCP: ~500 saved. Hidden: claude.ai Gmail (2 tools).',
      '  Agent types: 1 of 2 offered. Hidden: claude-code-guide.',
    ].join('\n'),
  )
  // A session with no skills still shows what the persona saves on MCP.
  const noSkills = describeContext('dev', persona, { ...known, skills: [] }, mcpTools, { skills: 0, mcp: 2_000 })
  expect(noSkills).toMatch(/^dev persona saves ~500 tokens/)
  expect(noSkills).toMatch(/MCP: ~500 saved\. Hidden: claude\.ai Gmail \(2 tools\)\./)
  expect(describeContext('dev', persona, known, mcpTools, null)).toMatch(/after the first request/)
})

test('/context ends with the persona section, and is left alone with no persona', async ($, on) => {
  world(on)
  await start($)
  const context = () =>
    $.command.run({ command: 'context', args: '', origin: { kind: 'composer' }, presentation: { isFullscreen: true, columns: 120 } })
  expect((await context()).text).toBe('core ran it')

  await persona($, 'dev --keep')
  expect((await context()).text).toBe('core ran it\n\ndev persona is active. It shows the tokens it saves after the first request.')
  await attachment($, 'skill_listing', SKILLS)
  const ran = await context()
  expect(ran.text).toMatch(/^core ran it\n\ndev persona saves ~\d+ tokens/)
  expect(ran.text).toMatch(/Hidden: gideon:gideon, ops:grafana/)
  expect(ran.text).toMatch(/Hidden: claude\.ai Gmail \(1 tool\)/)
  expect(ran.context?.at(-1)).toMatch(/^dev persona saves/)
})
