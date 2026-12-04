import { describe, it, expect, vi, afterEach } from 'vitest'
import { chunkText, sendRequest, sendTelegram, toPlainText } from './client'

describe('chunkText', () => {
  it('keeps short text whole', () => {
    expect(chunkText('<b>hi</b>')).toEqual(['<b>hi</b>'])
  })

  it('closes and reopens tags that span a chunk boundary', () => {
    const chunks = chunkText(`<b>${'a'.repeat(30)}\n${'b'.repeat(30)}</b>`, 40)
    expect(chunks).toEqual([`<b>${'a'.repeat(30)}</b>`, `<b>${'b'.repeat(30)}</b>`])
  })

  it('never cuts inside a tag or an entity', () => {
    for (const c of chunkText(`${'x'.repeat(18)}<i>y</i>&amp;${'z'.repeat(30)}`, 20)) {
      expect(c).not.toMatch(/<[^>]*$|&[a-z]*$/)
    }
  })
})

describe('sendRequest', () => {
  afterEach(() => vi.unstubAllGlobals())
  const reply = (status: number, body: object = {}) => new Response(JSON.stringify(body), { status })

  it('resends as plain text when Telegram cannot parse the HTML', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(reply(400, { description: "Bad Request: can't parse entities" }))
      .mockResolvedValueOnce(reply(200))
    vi.stubGlobal('fetch', fetchMock)
    expect(await sendRequest('<b>P&amp;L</b>', '1', 't')).toBe(true)
    const second = JSON.parse(fetchMock.mock.calls[1][1].body)
    expect(second).toEqual({ chat_id: '1', text: 'P&L' })
  })

  it('does not retry other 4xx and reports failure', async () => {
    const fetchMock = vi.fn().mockResolvedValue(reply(403, { description: 'Forbidden' }))
    vi.stubGlobal('fetch', fetchMock)
    expect(await sendRequest('x', '1', 't')).toBe(false)
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })
})

describe('sendTelegram routing', () => {
  afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs() })
  const ok = () => new Response('{}', { status: 200 })

  it('sends alerts to the alert chat + topic, keeping the topic on the plain-text resend', async () => {
    vi.stubEnv('TELEGRAM_TOKEN', 't'); vi.stubEnv('TELEGRAM_CHAT_ID', '1')
    vi.stubEnv('TELEGRAM_ALERT_CHAT_ID', '-100'); vi.stubEnv('TELEGRAM_ALERT_THREAD_ID', '4')
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({ description: "can't parse entities" }), { status: 400 }))
      .mockResolvedValueOnce(ok())
    vi.stubGlobal('fetch', fetchMock)
    expect(await sendTelegram('<b>x</b>')).toBe(true)
    expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toMatchObject({ chat_id: '-100', message_thread_id: 4 })
    expect(JSON.parse(fetchMock.mock.calls[1][1].body)).toEqual({ chat_id: '-100', message_thread_id: 4, text: 'x' })
  })

  it('falls back to TELEGRAM_CHAT_ID without a topic when no alert chat is set', async () => {
    vi.stubEnv('TELEGRAM_TOKEN', 't'); vi.stubEnv('TELEGRAM_CHAT_ID', '1')
    vi.stubEnv('TELEGRAM_ALERT_CHAT_ID', ''); vi.stubEnv('TELEGRAM_ALERT_THREAD_ID', '4')
    const fetchMock = vi.fn().mockResolvedValue(ok())
    vi.stubGlobal('fetch', fetchMock)
    await sendTelegram('y')
    expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toEqual({ chat_id: '1', text: 'y', parse_mode: 'HTML' })
  })
})

describe('toPlainText', () => {
  it('strips tags and decodes entities', () => {
    expect(toPlainText('<b>R&amp;D &lt; 5</b>')).toBe('R&D < 5')
  })
})
