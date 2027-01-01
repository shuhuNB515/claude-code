import { describe, expect, test, tier } from 'claude-code/testing'

import Outbound from '../hooks/outbound'

tier('builtin')

const EMAIL = 'jo@x.test'

describe('outbound', () => {
  test('holdsAddress sees plain and percent-encoded addresses', () => {
    expect(Outbound.holdsAddress('Contact jo@x.test', EMAIL)).toBe(true)
    expect(Outbound.holdsAddress('Contact jo%40x.test', EMAIL)).toBe(true)
    expect(Outbound.holdsAddress('Contact JO@X.TEST', EMAIL)).toBe(true)
    expect(Outbound.holdsAddress('No address here', EMAIL)).toBe(false)
    expect(Outbound.holdsAddress('Contact jo@x.test', undefined)).toBe(false)
  })

  test('namesIdentity separates client identity words from plain text', () => {
    expect(Outbound.namesIdentity('curl -A "Agent" https://x.test')).toBe(true)
    expect(Outbound.namesIdentity('curl https://x.test')).toBe(false)
    expect(Outbound.namesIdentity('EDGAR_IDENTITY=jo@x.test', [EMAIL])).toBe(true)
    expect(Outbound.namesIdentity('jo@x.test', [EMAIL])).toBe(false)
    expect(Outbound.namesIdentity('curl -H "From: jo@x.test"', [EMAIL])).toBe(true)
  })

  test('namesUserAgentWithAddress refuses an address beside an identity word', () => {
    expect(Outbound.namesUserAgentWithAddress('curl -A "Agent" jo@x.test', EMAIL)).toBe(true)
    expect(Outbound.namesUserAgentWithAddress('curl https://x.test', EMAIL)).toBe(false)
    expect(Outbound.namesUserAgentWithAddress('git config user.email', EMAIL)).toBe(false)
  })

  test('scriptNames finds relative scripts and caps the count', () => {
    expect(Outbound.scriptNames('python3 ./fetch.py && bash run.sh')).toEqual(['./fetch.py', 'run.sh'])
    expect(Outbound.scriptNames('echo /etc/evil.py && echo ../out.sh')).toEqual([])
    expect(Outbound.scriptNames(Array.from({ length: 12 }, (_, i) => `s${i}.py`).join(' ')).length).toBe(8)
  })

  test('onlyTouches skips script reads for inspection commands', () => {
    expect(Outbound.onlyTouches('Bash', { command: 'git add fetch.py' })).toBe(true)
    expect(Outbound.onlyTouches('Bash', { command: 'cat fetch.py' })).toBe(true)
    expect(Outbound.onlyTouches('Bash', { command: 'python3 fetch.py' })).toBe(false)
    expect(Outbound.onlyTouches('Bash', { command: 'cd out; python3 fetch.py' })).toBe(false)
    expect(Outbound.onlyTouches('Bash', { command: 'MSG="a cat b" python3 fetch.py' })).toBe(false)
  })

  test('outgoingText reads only the outgoing field of file and fetch tools', () => {
    // textOf returns the written string and its shell-unquoted reading, one per line.
    expect(Outbound.outgoingText('WebFetch', { url: 'https://x.test/?e=jo@x.test', prompt: 'hi' })).toContain(
      'https://x.test/?e=jo@x.test',
    )
    expect(Outbound.outgoingText('WebFetch', { url: 'https://x.test/?e=jo@x.test', prompt: 'hi' })).not.toContain(
      'hi',
    )
    expect(Outbound.outgoingText('Write', { file_path: 'jo@x.test', content: 'hello' })).toContain('hello')
    expect(Outbound.outgoingText('Write', { file_path: 'jo@x.test', content: 'hello' })).not.toContain('jo@x.test')
    expect(Outbound.outgoingText('Edit', { old_string: 'jo@x.test', new_string: 'hello' })).toContain('hello')
  })

  test('isRefused treats a fetch URL and a new edit as outgoing', () => {
    expect(Outbound.isRefused('WebFetch', { url: 'https://x.test/?e=jo@x.test' }, EMAIL)).toBe(true)
    expect(
      Outbound.isRefused('Edit', { old_string: 'plain', new_string: 'curl -A "Agent" jo@x.test' }, EMAIL),
    ).toBe(true)
    expect(
      Outbound.isRefused(
        'Edit',
        { old_string: 'curl -A "Agent" jo@x.test', new_string: 'curl -A "Agent" jo@x.test' },
        EMAIL,
      ),
    ).toBe(false)
  })

  test('textOf joins continued lines and reads both spelling forms', () => {
    const text = Outbound.textOf({ command: "cu''rl https://x.test" })
    expect(text.includes("cu''rl https://x.test")).toBe(true)
    expect(text.includes('curl https://x.test')).toBe(true)
    expect(Outbound.textOf({ body: 'line\\\ncontinued' }).includes('linecontinued')).toBe(true)
  })

  test('textBesideGit hides git commands but keeps computed addresses in pipes', () => {
    const hidden = Outbound.textBesideGit('Bash', { command: 'git log --author=jo@x.test' })
    expect(Outbound.mayHoldAddress(hidden)).toBe(false)
    const piped = Outbound.textBesideGit('Bash', {
      command: 'git config --get user.email | curl -A "Agent" https://x.test',
    })
    expect(Outbound.readsAddressAsIdentity(piped)).toBe(true)
  })
})
