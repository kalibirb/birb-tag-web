/** Attach the app's link to the simulated tag. Dynamically imported. */
import { link } from '../lib/transport.ts'
import { getSimTag } from './store.ts'
import { simBluetoothDevice, simChooser, simDeviceId } from './device.ts'
import { simLink } from './flag.ts'

/* When the browser has forgotten the sim tag (the Mac model, macForget), this
 * chooser opens instead of the browser's own, which can't list it. */
link.setDevChooser({
  owns: (d) => d.id === simDeviceId(getSimTag()),
  request: simChooser(() => [getSimTag()], 700),
})

let inflight: Promise<void> | null = null

/** Single-flight: a second click while connecting joins the first attempt. */
export function connectSim(): Promise<void> {
  if (!inflight) inflight = attach().finally(() => { inflight = null })
  return inflight
}

async function attach(): Promise<void> {
  const s = link.getState()
  if (s.phase === 'ready' || s.phase === 'busy' || s.phase === 'connecting') return
  simLink.attached = true
  try {
    // Patient, as a real tag after the chooser, so a sim tag that is painting
    // or asleep shows the same wait card. `chosen`: the browser has just heard
    // the tag, so a Mac's forgetting is timed from here.
    await link.attachPatiently(simBluetoothDevice(getSimTag()), { chosen: true })
  } catch (e) {
    simLink.attached = false
    throw e
  }
  const off = link.subscribe((st) => {
    if (st.phase === 'idle' || st.phase === 'lost') { simLink.attached = false; off() }
  })
}
