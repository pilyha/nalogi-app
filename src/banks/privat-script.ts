/*
 * The script the user puts into their own Google account (script.google.com).
 * It reads the bank's letters under one Gmail label and sends them to the user's
 * Worker.  Tried in tools/privat-test.ts with a fake Gmail.
 */

export const LABEL = 'Приват'

/** `appsscript.json`: without it Google would ask for the right to change and delete mail. */
export const MANIFEST = `{
  "timeZone": "Europe/Kyiv",
  "dependencies": {
    "enabledAdvancedServices": [{ "userSymbol": "Gmail", "version": "v1", "serviceId": "gmail" }]
  },
  "oauthScopes": [
    "https://www.googleapis.com/auth/gmail.readonly",
    "https://www.googleapis.com/auth/script.external_request",
    "https://www.googleapis.com/auth/script.scriptapp"
  ],
  "exceptionLogging": "STACKDRIVER",
  "runtimeVersion": "V8"
}
`

export const mailScript = (address: string, key: string) => `// Передаёт письма Привата об операциях в твою копию приложения «Налоги».
// Берёт только письма с ярлыком «${LABEL}» и ничего не меняет в почте.
// KEY секретный: не показывай этот текст никому.
const ADDRESS = '${address}'
const KEY = '${key}'
const LABEL = '${LABEL}'

// Запусти один раз, дальше письма уходят сами каждые 5 минут.
function start() {
  send()
  ScriptApp.getProjectTriggers().forEach((t) => ScriptApp.deleteTrigger(t))
  ScriptApp.newTrigger('send').timeBased().everyMinutes(5).create()
}

function send() {
  const memory = PropertiesService.getScriptProperties()
  const mark = 'since ' + KEY.slice(0, 8) // с новым ключом письма отправятся заново
  const since = memory.getProperty(mark)
  const began = Math.floor(Date.now() / 1000)

  const found = []
  let page
  do {
    const list = Gmail.Users.Messages.list('me', { q: 'label:' + LABEL + (since ? ' after:' + since : ''), maxResults: 100, pageToken: page })
    found.push(...(list.messages || []))
    page = list.nextPageToken
  } while (page && found.length < 300)

  const letters = found.map(({ id }) => {
    const m = Gmail.Users.Messages.get('me', id, { format: 'full' })
    return { id, at: Number(m.internalDate), text: (textOf(m.payload) || m.snippet || '').split('Хочете отримувати')[0].trim().slice(0, 500) }
  })
  // без новых писем тоже: приложение видит, что скрипт работает
  for (let i = 0; i === 0 || i < letters.length; i += 100) {
    const answer = UrlFetchApp.fetch(ADDRESS, {
      method: 'post', contentType: 'application/json', headers: { Authorization: 'Bearer ' + KEY },
      payload: JSON.stringify({ letters: letters.slice(i, i + 100) }), muteHttpExceptions: true,
    })
    if (answer.getResponseCode() !== 200) throw new Error('Приложение не приняло письма, ответ ' + answer.getResponseCode())
  }
  memory.setProperty(mark, String(began - 600))
}

function textOf(part) {
  const parts = part.parts || []
  const html = part.mimeType === 'text/html'
  if ((html || part.mimeType === 'text/plain') && part.body && part.body.data) {
    const data = part.body.data
    const type = (part.headers || []).find((h) => h.name.toLowerCase() === 'content-type')
    const charset = /charset="?([\\w-]+)/i.exec(type ? type.value : '')
    const text = Utilities.newBlob(typeof data === 'string' ? Utilities.base64DecodeWebSafe(data) : data).getDataAsString(charset ? charset[1] : 'UTF-8')
    return (html ? text.replace(/<!--[^]*?-->|<(head|style|script)[^]*?<\\/\\1>/gi, ' ').replace(/<[^>]+>/g, ' ') : text)
      .replace(/&nbsp;|&#160;|\\s+/g, ' ').trim()
  }
  const inHtml = parts.filter((p) => p.mimeType !== 'text/plain').map(textOf).find(Boolean)
  return inHtml || parts.map(textOf).find(Boolean) || ''
}
`
