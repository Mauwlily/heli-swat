# IRON ROTOR (`heli-swat`)

A first-person Three.js boss-fight game set in a sunset shipping dockyard. Face an ultra-armored gunship helicopter, use **4 mounted rocket launchers** to blast off its belly armor plates, shoot the exposed **red fuses**, and climb the central **Tower Crane** to physically swat the crippled helicopter out of the sky.

## Gameplay Loop
1. **Survive & Traverse**: Duck behind shipping containers and covered bridges to avoid telegraphed minigun strafes and rocket barrages.
2. **Mounted Rocket Launchers (×4)**: Reach each of the 4 anti-air rocket launchers, press `E` to mount, lock on, and fire to shear off a belly armor plate.
3. **Pop the Red Fuses**: ADS (`RMB`) with your M41 Carbine and shoot the glowing red fuse exposed on the helicopter's belly.
4. **Tower Crane Finale**: After popping the 4th fuse, the helicopter becomes visibly wonky and unable to flee. Climb the central Tower Crane (or ride the express hoist at the base), enter the cab (`E`), wind up heavy slewing momentum (`A`/`D` + optional `Shift`/`LMB` full throttle), track it through the cab windows with the mouse, and smash it out of the sky!

## Controls
- **Move / Sprint / Jump / Crouch**: `WASD` / `Shift` / `Space` / `C` or `Ctrl`
- **Fire / ADS / Reload**: `LMB` / `RMB` / `R`
- **Interact** (Mount Launcher / Crane Hoist / Enter Crane Cab): `E`
- **Tower Crane Cab**: `A`/`D` to slew with real inertia • `Mouse` to look around cab • `Shift`/`LMB` for full diesel throttle • `Space`/`RMB` for mechanical slew brake

## Running Locally
```bash
npm install
npm run dev
```

## Tests & Production Build
```bash
npm test
npm run build
```
