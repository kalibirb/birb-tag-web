/**
 * The full simulator's own controls: Pass issuer, test firmware, a brand-new
 * tag. Dev and VITE_BIRB_SIM=1 builds only: SimPanel loads this behind a
 * literal build test, so a normal build has none of it.
 */
import { useState } from 'react'
import { faCertificate, faDownload, faTrashCan } from '@fortawesome/free-solid-svg-icons'
import { Button, ConfirmButton, Field, Segmented } from '../components/ui.tsx'
import { SIM_PRODUCT_ID } from '../lib/gbl.ts'
import { simMode } from './flag.ts'
import { forgetSimTag } from './store.ts'
import { sampleGbl } from './firmware.ts'
import { simIssuer } from './met.ts'
import type { PartProps } from './simui.ts'

/** A valid update one minor version up. The link is made in the document
 *  clicked in: the panel may be in a window of its own. */
function downloadTestFirmware(fw: string, doc: Document) {
  const m = /^(\d+)\.(\d+)/.exec(fw)
  const version = m ? ((Number(m[1]) << 8) | Number(m[2])) + 1 : 0x0033
  // The sim-only product id: refused for a real tag.
  const gbl = sampleGbl({ version, size: 120 * 1024, seed: version, productId: SIM_PRODUCT_ID })
  const url = URL.createObjectURL(new Blob([gbl as BlobPart], { type: 'application/octet-stream' }))
  const a = doc.createElement('a')
  a.href = url
  a.download = `birb-sim-${version >> 8}.${version & 0xff}.gbl`
  doc.body.append(a)
  a.click()
  a.remove()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}

/** 'certify': a key and certificate from the sim's issuer. 'settings': the
 *  issuer built in, test firmware, a new tag. */
export default function SimFull({ part, tag, v }: PartProps) {
  const [working, setWorking] = useState(false)
  const m = v.met
  if (part === 'certify') {
    if (!m || !(m.key === 'none' || m.key === 'uncertified') || m.issuer !== 'sim') return null
    return (
      <Button size="sm" block icon={faCertificate} className="font-sans" disabled={working}
              title="A key pair and a certificate from the sim's issuer, as the issuer's app gives them"
              onClick={() => { setWorking(true); void simIssuer().then((i) => tag.seedMetCertificate(i)).finally(() => setWorking(false)) }}>
        Certify with the sim's issuer
      </Button>
    )
  }
  return (
    <>
      {m && (
        <>
          <Field group label="Pass issuer built in">
            <Segmented size="sm" value={m.issuer ?? 'none'}
                       onChange={(x) => void (x === 'none' ? tag.seedIssuer(null) : simIssuer().then((i) => tag.seedIssuer(i.pub, 'sim')))}
                       options={[{ value: 'sim', label: "The sim's" }, ...(m.issuer === 'other' ? [{ value: 'other', label: 'Another' }] : []),
                         { value: 'none', label: 'None' }]} />
          </Field>
        </>
      )}
      <Button size="sm" block icon={faDownload} title="An update one minor version up" onClick={(e) => downloadTestFirmware(v.fw, e.currentTarget.ownerDocument)}>
        Test firmware (.gbl)
      </Button>
      {!simMode.demo && (
        <ConfirmButton size="sm" variant="danger" block icon={faTrashCan} confirmLabel="Tap again: new tag, empty flash"
                       onConfirm={forgetSimTag}>Replace with a brand-new tag</ConfirmButton>
      )}
    </>
  )
}
