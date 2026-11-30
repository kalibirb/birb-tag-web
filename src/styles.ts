/**
 * The stylesheets, shared by the app and the event leaderboard's page:
 * imported from one module, the build makes them one CSS file both pages link,
 * not two requests on the app's first load.
 */
/* Self-hosted variable fonts, bundled by Vite: no CDN, so the app still works
 * offline and over LAN HTTPS with the phone nowhere near the internet. */
import '@fontsource-variable/urbanist'
import '@fontsource-variable/inter'
import '@fontsource-variable/jetbrains-mono'
// Fonts for text on the tag (lib/compose.ts FONTS): Latin only, loaded when first used.
import '@fontsource/press-start-2p/latin-400.css'
import '@fontsource/vt323/latin-400.css'
import '@fontsource/silkscreen/latin-400.css'
import '@fontsource/silkscreen/latin-700.css'
import '@fontsource/bebas-neue/latin-400.css'
import '@fontsource/anton/latin-400.css'
import '@fontsource/archivo-black/latin-400.css'
import '@fontsource/comic-neue/latin-400.css'
import '@fontsource/comic-neue/latin-700.css'
import '@fontsource/bungee/latin-400.css'
import '@fontsource/lilita-one/latin-400.css'
import '@fontsource/black-ops-one/latin-400.css'
import '@fontsource/permanent-marker/latin-400.css'
import '@fontsource/pacifico/latin-400.css'
import '@fontsource/abril-fatface/latin-400.css'
import '@fontsource/space-mono/latin-400.css'
import '@fontsource/space-mono/latin-700.css'
import '@fontsource/tiny5/latin-400.css'
import '@fontsource/micro-5/latin-400.css'
import './fonts.css' // Playfair Display, Space Grotesk, Roboto Slab, Oswald, Fredoka, Nunito, Caveat, Pixelify Sans
import './index.css'
