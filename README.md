# IRON ROTOR (`heli-swat`)

A first-person Three.js boss-fight game set in a sunset shipping dockyard. Face an ultra-armored gunship helicopter, use **4 mounted rocket launchers** to blast off its belly armor plates, shoot the exposed **red fuses**, and climb the central **Tower Crane** to physically swat the crippled helicopter out of the sky.

## Gameplay Loop
1. **Survive & Traverse**: Duck behind shipping containers and covered bridges to avoid telegraphed minigun strafes and rocket barrages.
2. **Mounted Rocket Launchers (×4)**: Reach each of the 4 anti-air rocket launchers, press `E` to mount, lock on, and fire to shear off a belly armor plate.
3. **Pop the Red Fuses**: ADS (`RMB`) with your M41 Carbine and shoot the glowing red fuse exposed on the helicopter's belly.
4. **Tower Crane Finale**: After popping the 4th fuse, the helicopter becomes visibly wonky and unable to flee. Climb the central Tower Crane (or ride the express hoist at the base), enter the cab (`E`), charge **Hydraulic Overdrive** (`Hold LMB`), and release to swat it out of the air!

## Controls
- **Move / Sprint / Jump / Crouch**: `WASD` / `Shift` / `Space` / `C` or `Ctrl`
- **Fire / ADS / Reload**: `LMB` / `RMB` / `R`
- **Interact** (Mount Launcher / Crane Hoist / Enter Crane Cab): `E`
- **Tower Crane Cab**: `A`/`D` or Mouse to slew • `Hold LMB` to charge • `Release LMB` to power-swat (`RMB` reverses whip direction)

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
