/**
 * Tools that act on the tag straight away: flash its LED, and write or read
 * its NFC link. Both wait for the owner's link (`locked` says why).
 */
import { useState } from 'react'
import { faBolt, faDownload, faLightbulb, faPen, faStop } from '@fortawesome/free-solid-svg-icons'
import { faNfcSymbol } from '@fortawesome/free-brands-svg-icons'
import { link } from '../lib/transport.ts'
import { NFC_LINK_MAX, linkBytes } from '../lib/protocol.ts'
import { LED_COLOURS, ledPattern } from '../lib/image.ts'
import type { Run } from '../types.ts'
import { Button, Card, Field, Hint, Input, Slider, Swatches } from '../components/ui.tsx'

/* How each RGB332 LED colour looks as a swatch. */
const LED_CSS: Record<string, string> = {
  Red: '#e5413a', Green: '#2f9e5a', Blue: '#3b6fe0', Yellow: '#f0bd2b', White: '#ffffff',
}

export function LedCard({ run, locked }: { run: Run; locked: string | null }) {
  const [colour, setColour] = useState<number>(LED_COLOURS[0].value)
  const [count, setCount] = useState(3)
  return (
    <Card title="LED" icon={faLightbulb}>
      <div className="space-y-4">
        <Field group label="Colour">
          <Swatches value={colour} onChange={setColour}
                    options={LED_COLOURS.map((c) => ({ value: c.value, color: LED_CSS[c.label] ?? '#999', label: c.label }))} />
        </Field>
        <Field label="Flashes" value={count}>
          <Slider min={1} max={9} value={count} onChange={(e) => setCount(Number(e.target.value))} />
        </Field>
        <div className="grid grid-cols-2 gap-2">
          <Button variant="primary" icon={faBolt} disabled={locked !== null}
                  onClick={() => void run('Flashing', () => link.ledActivate(ledPattern(colour, count)))}>Flash</Button>
          <Button icon={faStop} disabled={locked !== null} onClick={() => void run('LED stopped', () => link.ledStop())}>Stop</Button>
        </div>
      </div>
      {locked && <Hint className="mt-3">{locked}</Hint>}
    </Card>
  )
}

export function NfcCard({ run, locked }: { run: Run; locked: string | null }) {
  const [url, setUrl] = useState('https://')
  const bytes = linkBytes(url)
  const long = bytes > NFC_LINK_MAX
  return (
    <Card title="NFC link" icon={faNfcSymbol}>
      <div className="grid gap-4 sm:grid-cols-[1fr_auto] sm:items-end">
        <Field label="Link" value={<span className={long ? 'font-bold text-accent' : undefined}>{bytes}/{NFC_LINK_MAX}</span>}>
          <Input type="url" value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://…"
                 aria-invalid={long} />
        </Field>
        <div className="grid grid-cols-2 gap-2 sm:flex">
          <Button variant="primary" icon={faPen} disabled={locked !== null || long || url.length < 9}
                  onClick={() => void run('NFC link written', () => link.writeNfcUrl(url))}>Write</Button>
          <Button icon={faDownload} disabled={locked !== null} onClick={() => void run('NFC read', async () => {
            const r = await link.readNfc()
            if (!r) throw new Error('Nothing readable — or NFC is off in the config.')
            return `The tag holds: ${new TextDecoder().decode(r.data)}`
          })}>Read back</Button>
        </div>
      </div>
      {long && (
        <Hint tone="err" className="mt-3">Too long: {bytes} bytes, and {NFC_LINK_MAX} fit. Try a shorter address or a link shortener.</Hint>
      )}
      <Hint className="mt-3">{locked ?? "A slot's own link replaces this when that slot is shown."}</Hint>
    </Card>
  )
}
