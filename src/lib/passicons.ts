/**
 * BirB Pass icons: every tag met gets one of 96 Font Awesome icons on one of 8
 * tiles, picked from its fingerprint (the first 8 bytes of SHA-256 of its public
 * key) -- random-looking, but the same for that tag in every browser, forever.
 * Pure TS, no JSX or class names, so node can test it (passicons.test.ts).
 */
/* Each icon from its own module, not the package's index: whatever is taken from
 * the index goes into the icon chunk every page loads first, and these belong in
 * the Pass tab's chunk. In the bank's order. */
import { faCat } from '@fortawesome/free-solid-svg-icons/faCat'
import { faDog } from '@fortawesome/free-solid-svg-icons/faDog'
import { faFish } from '@fortawesome/free-solid-svg-icons/faFish'
import { faFrog } from '@fortawesome/free-solid-svg-icons/faFrog'
import { faHippo } from '@fortawesome/free-solid-svg-icons/faHippo'
import { faHorse } from '@fortawesome/free-solid-svg-icons/faHorse'
import { faOtter } from '@fortawesome/free-solid-svg-icons/faOtter'
import { faCow } from '@fortawesome/free-solid-svg-icons/faCow'
import { faKiwiBird } from '@fortawesome/free-solid-svg-icons/faKiwiBird'
import { faCrow } from '@fortawesome/free-solid-svg-icons/faCrow'
import { faFeather } from '@fortawesome/free-solid-svg-icons/faFeather'
import { faDragon } from '@fortawesome/free-solid-svg-icons/faDragon'
import { faShrimp } from '@fortawesome/free-solid-svg-icons/faShrimp'
import { faWorm } from '@fortawesome/free-solid-svg-icons/faWorm'
import { faBug } from '@fortawesome/free-solid-svg-icons/faBug'
import { faPaw } from '@fortawesome/free-solid-svg-icons/faPaw'
import { faAppleWhole } from '@fortawesome/free-solid-svg-icons/faAppleWhole'
import { faLemon } from '@fortawesome/free-solid-svg-icons/faLemon'
import { faCarrot } from '@fortawesome/free-solid-svg-icons/faCarrot'
import { faPepperHot } from '@fortawesome/free-solid-svg-icons/faPepperHot'
import { faPizzaSlice } from '@fortawesome/free-solid-svg-icons/faPizzaSlice'
import { faBurger } from '@fortawesome/free-solid-svg-icons/faBurger'
import { faHotdog } from '@fortawesome/free-solid-svg-icons/faHotdog'
import { faCheese } from '@fortawesome/free-solid-svg-icons/faCheese'
import { faIceCream } from '@fortawesome/free-solid-svg-icons/faIceCream'
import { faCookieBite } from '@fortawesome/free-solid-svg-icons/faCookieBite'
import { faCakeCandles } from '@fortawesome/free-solid-svg-icons/faCakeCandles'
import { faBreadSlice } from '@fortawesome/free-solid-svg-icons/faBreadSlice'
import { faMugHot } from '@fortawesome/free-solid-svg-icons/faMugHot'
import { faBowlRice } from '@fortawesome/free-solid-svg-icons/faBowlRice'
import { faSeedling } from '@fortawesome/free-solid-svg-icons/faSeedling'
import { faLeaf } from '@fortawesome/free-solid-svg-icons/faLeaf'
import { faTree } from '@fortawesome/free-solid-svg-icons/faTree'
import { faClover } from '@fortawesome/free-solid-svg-icons/faClover'
import { faWheatAwn } from '@fortawesome/free-solid-svg-icons/faWheatAwn'
import { faMountain } from '@fortawesome/free-solid-svg-icons/faMountain'
import { faVolcano } from '@fortawesome/free-solid-svg-icons/faVolcano'
import { faCampground } from '@fortawesome/free-solid-svg-icons/faCampground'
import { faWater } from '@fortawesome/free-solid-svg-icons/faWater'
import { faSailboat } from '@fortawesome/free-solid-svg-icons/faSailboat'
import { faAnchor } from '@fortawesome/free-solid-svg-icons/faAnchor'
import { faUmbrella } from '@fortawesome/free-solid-svg-icons/faUmbrella'
import { faIgloo } from '@fortawesome/free-solid-svg-icons/faIgloo'
import { faSnowman } from '@fortawesome/free-solid-svg-icons/faSnowman'
import { faSnowflake } from '@fortawesome/free-solid-svg-icons/faSnowflake'
import { faMitten } from '@fortawesome/free-solid-svg-icons/faMitten'
import { faSun } from '@fortawesome/free-solid-svg-icons/faSun'
import { faCloud } from '@fortawesome/free-solid-svg-icons/faCloud'
import { faRainbow } from '@fortawesome/free-solid-svg-icons/faRainbow'
import { faStar } from '@fortawesome/free-solid-svg-icons/faStar'
import { faMeteor } from '@fortawesome/free-solid-svg-icons/faMeteor'
import { faRocket } from '@fortawesome/free-solid-svg-icons/faRocket'
import { faSatellite } from '@fortawesome/free-solid-svg-icons/faSatellite'
import { faUserAstronaut } from '@fortawesome/free-solid-svg-icons/faUserAstronaut'
import { faAtom } from '@fortawesome/free-solid-svg-icons/faAtom'
import { faRobot } from '@fortawesome/free-solid-svg-icons/faRobot'
import { faMagnet } from '@fortawesome/free-solid-svg-icons/faMagnet'
import { faBinoculars } from '@fortawesome/free-solid-svg-icons/faBinoculars'
import { faCompass } from '@fortawesome/free-solid-svg-icons/faCompass'
import { faCameraRetro } from '@fortawesome/free-solid-svg-icons/faCameraRetro'
import { faTrafficLight } from '@fortawesome/free-solid-svg-icons/faTrafficLight'
import { faGlasses } from '@fortawesome/free-solid-svg-icons/faGlasses'
import { faBell } from '@fortawesome/free-solid-svg-icons/faBell'
import { faMusic } from '@fortawesome/free-solid-svg-icons/faMusic'
import { faGuitar } from '@fortawesome/free-solid-svg-icons/faGuitar'
import { faDrum } from '@fortawesome/free-solid-svg-icons/faDrum'
import { faHeadphones } from '@fortawesome/free-solid-svg-icons/faHeadphones'
import { faMicrophone } from '@fortawesome/free-solid-svg-icons/faMicrophone'
import { faRecordVinyl } from '@fortawesome/free-solid-svg-icons/faRecordVinyl'
import { faMasksTheater } from '@fortawesome/free-solid-svg-icons/faMasksTheater'
import { faClapperboard } from '@fortawesome/free-solid-svg-icons/faClapperboard'
import { faDice } from '@fortawesome/free-solid-svg-icons/faDice'
import { faPuzzlePiece } from '@fortawesome/free-solid-svg-icons/faPuzzlePiece'
import { faGamepad } from '@fortawesome/free-solid-svg-icons/faGamepad'
import { faChessRook } from '@fortawesome/free-solid-svg-icons/faChessRook'
import { faFutbol } from '@fortawesome/free-solid-svg-icons/faFutbol'
import { faTableTennisPaddleBall } from '@fortawesome/free-solid-svg-icons/faTableTennisPaddleBall'
import { faTrophy } from '@fortawesome/free-solid-svg-icons/faTrophy'
import { faFlagCheckered } from '@fortawesome/free-solid-svg-icons/faFlagCheckered'
import { faBicycle } from '@fortawesome/free-solid-svg-icons/faBicycle'
import { faCarSide } from '@fortawesome/free-solid-svg-icons/faCarSide'
import { faTruckMonster } from '@fortawesome/free-solid-svg-icons/faTruckMonster'
import { faTractor } from '@fortawesome/free-solid-svg-icons/faTractor'
import { faTrain } from '@fortawesome/free-solid-svg-icons/faTrain'
import { faBus } from '@fortawesome/free-solid-svg-icons/faBus'
import { faCableCar } from '@fortawesome/free-solid-svg-icons/faCableCar'
import { faPlane } from '@fortawesome/free-solid-svg-icons/faPlane'
import { faGhost } from '@fortawesome/free-solid-svg-icons/faGhost'
import { faCrown } from '@fortawesome/free-solid-svg-icons/faCrown'
import { faGem } from '@fortawesome/free-solid-svg-icons/faGem'
import { faGift } from '@fortawesome/free-solid-svg-icons/faGift'
import { faHatWizard } from '@fortawesome/free-solid-svg-icons/faHatWizard'
import { faHeart } from '@fortawesome/free-solid-svg-icons/faHeart'
import { faSocks } from '@fortawesome/free-solid-svg-icons/faSocks'
import { faSpiral } from '@fortawesome/free-solid-svg-icons/faSpiral'
import { faFaceGrinStars } from '@fortawesome/free-solid-svg-icons/faFaceGrinStars'
import type { IconDefinition } from '@fortawesome/fontawesome-svg-core'

/** One of the panel's four inks: black, white, red, yellow. */
export type PassInk = 'k' | 'w' | 'r' | 'y'
/** A tile: its ground and the icon's ink on it. */
export interface PassTile { bg: PassInk; fg: PassInk }
/** A tag's look: its icon (and where it sits in the bank), in words, on its tile. */
export interface PassLook { index: number; icon: IconDefinition; name: string; tile: PassTile }

/* FROZEN once shipped. A tag's icon and tile are its position in these two
 * lists, so every owner's page shows every tag the same way. Never reorder,
 * insert, remove or replace an entry of PASS_ICONS or PASS_TILES, or change
 * their lengths (96 and 8): almost every tag met would get a new look. A name
 * (the words) may be reworded. If Font Awesome renames an export, import the
 * same glyph under its new name in the same place. passicons.test.ts pins both. */
export const PASS_ICONS: readonly (readonly [IconDefinition, string])[] = [
  // Animals
  [faCat, 'a cat'], [faDog, 'a dog'], [faFish, 'a fish'], [faFrog, 'a frog'], [faHippo, 'a hippo'], [faHorse, 'a horse'],
  [faOtter, 'an otter'], [faCow, 'a cow'], [faKiwiBird, 'a kiwi'], [faCrow, 'a crow'], [faFeather, 'a feather'], [faDragon, 'a dragon'],
  [faShrimp, 'a shrimp'], [faWorm, 'a worm'], [faBug, 'a beetle'], [faPaw, 'a paw print'],
  // Food and drink
  [faAppleWhole, 'an apple'], [faLemon, 'a lemon'], [faCarrot, 'a carrot'], [faPepperHot, 'a chilli'], [faPizzaSlice, 'a pizza slice'],
  [faBurger, 'a burger'], [faHotdog, 'a hot dog'], [faCheese, 'a wedge of cheese'], [faIceCream, 'an ice cream'], [faCookieBite, 'a cookie'],
  [faCakeCandles, 'a birthday cake'], [faBreadSlice, 'a slice of bread'], [faMugHot, 'a hot drink'], [faBowlRice, 'a bowl of rice'],
  // Plants, places and weather
  [faSeedling, 'a seedling'], [faLeaf, 'a leaf'], [faTree, 'a tree'], [faClover, 'a clover'], [faWheatAwn, 'an ear of wheat'],
  [faMountain, 'a mountain'], [faVolcano, 'a volcano'], [faCampground, 'a tent'], [faWater, 'waves'], [faSailboat, 'a sailboat'],
  [faAnchor, 'an anchor'], [faUmbrella, 'an umbrella'], [faIgloo, 'an igloo'], [faSnowman, 'a snowman'], [faSnowflake, 'a snowflake'],
  [faMitten, 'a mitten'], [faSun, 'a sun'], [faCloud, 'a cloud'], [faRainbow, 'a rainbow'],
  // Space and science
  [faStar, 'a star'], [faMeteor, 'a meteor'], [faRocket, 'a rocket'], [faSatellite, 'a satellite'], [faUserAstronaut, 'an astronaut'],
  [faAtom, 'an atom'], [faRobot, 'a robot'], [faMagnet, 'a magnet'],
  // Things
  [faBinoculars, 'binoculars'], [faCompass, 'a compass'], [faCameraRetro, 'a camera'], [faTrafficLight, 'a traffic light'],
  [faGlasses, 'glasses'], [faBell, 'a bell'],
  // Music and shows
  [faMusic, 'a music note'], [faGuitar, 'a guitar'], [faDrum, 'a drum'], [faHeadphones, 'headphones'], [faMicrophone, 'a microphone'],
  [faRecordVinyl, 'a record'], [faMasksTheater, 'theatre masks'], [faClapperboard, 'a clapperboard'],
  // Games and sport
  [faDice, 'dice'], [faPuzzlePiece, 'a puzzle piece'], [faGamepad, 'a gamepad'], [faChessRook, 'a chess rook'], [faFutbol, 'a football'],
  [faTableTennisPaddleBall, 'a ping-pong bat'], [faTrophy, 'a trophy'], [faFlagCheckered, 'a chequered flag'],
  // Getting about
  [faBicycle, 'a bicycle'], [faCarSide, 'a car'], [faTruckMonster, 'a monster truck'], [faTractor, 'a tractor'], [faTrain, 'a train'],
  [faBus, 'a bus'], [faCableCar, 'a cable car'], [faPlane, 'a plane'],
  // Fun
  [faGhost, 'a ghost'], [faCrown, 'a crown'], [faGem, 'a gem'], [faGift, 'a present'], [faHatWizard, "a wizard's hat"], [faHeart, 'a heart'],
  [faSocks, 'socks'], [faSpiral, 'a spiral'], [faFaceGrinStars, 'a starry-eyed grin'],
]
/* Two of the panel's four inks each, so the tag itself could draw one. Frozen
 * with PASS_ICONS, above. */
export const PASS_TILES: readonly PassTile[] = [
  { bg: 'y', fg: 'k' }, { bg: 'r', fg: 'w' }, { bg: 'k', fg: 'y' }, { bg: 'w', fg: 'r' },
  { bg: 'k', fg: 'w' }, { bg: 'w', fg: 'k' }, { bg: 'r', fg: 'k' }, { bg: 'k', fg: 'r' },
]
export const INK_NAME: Record<PassInk, string> = { k: 'black', w: 'white', r: 'red', y: 'yellow' }

const FP = /^[0-9a-f]{16}$/i
/** A fingerprint's look, or null for anything that isn't one (not read, no key).
 *  The icon is from its first 8 hex digits (2^32 mod 96 leaves 0-63 likelier
 *  by 1 in about 45 million: nothing), the tile from the next 4 (exactly
 *  even), so the two are independent: 768 looks. The last 4 are spare. */
export function passLook(fp: string | null | undefined): PassLook | null {
  if (typeof fp !== 'string' || !FP.test(fp)) return null
  const index = Number.parseInt(fp.slice(0, 8), 16) % PASS_ICONS.length
  const [icon, name] = PASS_ICONS[index]
  return { index, icon, name, tile: PASS_TILES[Number.parseInt(fp.slice(8, 12), 16) % PASS_TILES.length] }
}
/** A look in words: "a cat, black on yellow". */
export const passWords = (l: PassLook) => `${l.name}, ${INK_NAME[l.tile.fg]} on ${INK_NAME[l.tile.bg]}`
