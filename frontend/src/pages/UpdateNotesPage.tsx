import { useNavigate } from 'react-router-dom'

interface UpdateNote {
  version: string
  date: string
  title: string
  changes: string[]
}

// Add new updates at the top of this array
const UPDATE_NOTES: UpdateNote[] = [
  {
    version: 'v0.3.3',
    date: '',
    title: 'Major Update: New Attack Type, Server Changes, and More',
    changes: [
      'Added a new attack type: LASER. It is a hitscan, multi-pierce attack with higher damage but lower attack speed.',
      'Added multiple upgrades for the laser to play around with. VARIANTS NOT YET ADDED. Wave 10+ may be difficult without variants.',
      'Added dynamic upgrade field management for easy upgrade modificaiton.',
      'Updated server-side validation to support multiple attack types, hitscan attacks, and dynamic fire rates.',
      'Planned out laser variants.',
      'Damage numbers show how much damage is being done to the player and enemies. Damage numbers can be toggled in the settings menu.',
      'TODO: controller support?',
    ]
  },
  {
    version: 'v0.3.2',
    date: '2026-12-18',
    title: 'Huge Enemy + Balance changes. QoL and bug fixes. Visual Improvements.',
    changes: [
      'Fixed analytics for free upgrades.',
      'Added an auto-fire setting.',
      'Changed visuals for explosive bullets.',
      'Changed the pentagon/super pentagon and hexagon/super hexagon to have a different AI style. See below.',
      ' 1. Pentagon now moves slower and shoots a fast-moving, explosive projectile when in range. No longer teleports.',
      ' 2. Super Pentagon now moves slower and shoots a fast-moving, explosive projectile. No longer teleports. When in range, it will speed up towards the player, and denonate on death. Will charge the player when below 50% health.',
      ' 3. The hexagon will now move slowly away from the player when its shield is broken.',
      ' 4. The super hexagon now moves significantly slower and shoots its projectiles always. Now, it provides shields to the nearest 6 enemies in range and those enemies gain an 80% damage reduction. Breaking the super hexagon\'s shield will remove the shields from those enemies.',
      ' 5. Hexagon base health reduced from 800 -> 300.',
      'Changed waves to account for the new enemy changes.',
    ]
  },
  {
    version: 'v0.3.1',
    date: '2026-11-30',
    title: 'Quality of Life and Progression Improvements',
    changes: [
      'Added an intermission phase in between waves',
      'Added a shop button and made it accessible during intermission and from the pause menu.',
      'completely overhauled game economy. Fragments now drop from enemies and are used to purchase upgrades.',
      'Added keybinds.',
      'Performance boosts for mobile devices.',
      'More obscurity in account creation.',
      'Fonts handled locally rather than from Google API.',
    ]
  },
  {
    version: 'v0.3.0',
    date: '2026-10-28',
    title: 'New buffs and debuffs.',
    changes: [
      'Added loads of new buffs and debuffs. Buffs are temporary effects that can be applied to players or enemies. Buffs currently only come from upgrade bundles.',
      'Added a plan for two new attack types.',
      'Super square\'s projectiles now poison the player.',
      'Added icons for buffs and upgrades.',
      'Added HUD for buffs and debuffs.',
      'Explosion on kill now depends on the explosive bullets upgrade.',
      'Bullet pierce, dash count, and vampirism upgrades are a tier-based upgrade now requiring evolution upgrades to unlock higher tiers.',
      'Fixed Super Hexagon sound playing issue.'
    ]
  },
  {
    version: 'v0.2.9',
    date: '2026-09-16',
    title: 'Balancing, visual changes, new enemy, and waves 28-30 added.',
    changes: [
      'Improved mobile controls',
      'Enemy health numbers now compress as the number grows.',
      'Super octogon base health reduced from 1000 -> 800 and damage reduced from 30 -> 15.',
      'Square base health 200 -> 150 and will now run away and heal when below 50% health.',
      'Super hexagon shoots one projectile again, but moves while shooting.',
      'Super hexagon projectiles now last longer (1s -> 4s) and fly faster (400 -> 500).',
      'New enemy: Super Diamond. Dashes at the player more erratically. Tries to avoid the player when not dashing.'
    ]
  },
  {
    version: 'v0.2.8',
    date: '2026-09-08',
    title: 'Balancing and New Enemy',
    changes: [
      'Reduced the health of the Super Hexagon from 800 to 700.',
      'Super hexagon now shoots a projectile out of each corner but the projectiles die faster and had their damage reduced 100->70.',
      'Nerfed vampirism heal percentage amounts from 3->2, 10->5, and 25->15. Chances remain the same.',
      'Super triangle now shoots a projectile out of each corner and had its projectile damage reduced by 50%.',
      'Super triangle also now has a 7% chance to shoot projectiles no matter what.',
      'New enemy: SUPER OCTOGON. No spoilers here but it\'s more complex than most enemies.',
      'Reworked waves to add SUPER OCTOGON.',
      'On wave 10, you get to pick between 3 variant upgrades if you do not yet have one.',
      'Buffed all heal amount upgrades by 2x, but reduced their max stacks.',
      'Homing bullets can now ricochete.',
      'Added brightness settings to the options menu.',
      'Buckshot bullets now ignore 15 defense and pellets spawn damage increased from 30% to 60%.',
    ]
  },
  {
    version: 'v0.2.7',
    date: '2026-09-03',
    title: 'Ability implementation refactor, new Heal ability, fixed homing bullets, and balancing.',
    changes: [
      'Refactored how abilities are implemented and activated.',
      'Added a new Heal ability that restores 10% of max health when activated. Upgrades increase the ability',
      'Heal ability is now the default starting ability for all runs.',
      'Refactored Vampirism upgrades to be a chance to heal for a percentage of damage dealt, rather than a flat percentage of damage dealt.',
      'Stronger pierce now works as intended.',
      'A bullet that pierces an enemy will now instantly home in to other nearby enemies rather than having the delay of the just-hit enemy.',
      'Arrowheads segments no longer have significantly less health than the head, meaning the segments will remain alive longer.',
      'Increased the size of the Super Pentagon explosion.',
      'Reduced both pentagon and super pentagon teleport timers.',
    ]
  },
  {
    version: 'v0.2.6',
    date: '2026-09-02',
    title: 'Balancing and fixes',
    changes: [
      'Reduced the active time of explosive bullets 3000 ms -> 1250 ms.',
      'Explosive bullets explode on despawn.',
      'Bonus points per wave now starts at 20, increases by 1, and caps at 50.',
      'Show FPS setting now works as intended.',
    ]
  },
  {
    version: 'v0.2.5',
    date: '2026-09-02',
    title: 'Lighting System improvements',
    changes: [
      'Removed the computationally expensive radius parameter.',
      'Added lighting to most entities.',
    ]
  },
  {
    version: 'v0.2.4',
    date: '2026-08-18',
    title: 'Advanced Lighting System and Balancing',
    changes: [
      'Buckshot Pellets can now multi-hit bosses for extra damage. Each extra hit counts as a pierce.',
      'Increased enemy score drop chance.',
      'Added advanced lighting system.'
    ]
  },
  {
    version: 'v0.2.3',
    date: '2026-08-17',
    title: 'Settings fixes',
    changes: [
      'Sound sliders now work as intended.',
    ]
  },
  {
    version: 'v0.2.2',
    date: '2026-08-17',
    title: 'Wave changes, enemy changes, upgrade changes, and statistical tracking',
    changes: [
      'Enemies spawn faster after wave 10 onward.',
      'Change enemy spawn types for different waves.',
      'Added statistical tracking for player performance and future balancing.',
      'Homing bullets no longer knockback enemies, GET MOVING KID!',
      'Pentagon now teleports closer to the player, rather than away from the player.',
      'All teleporting enemies now visualize where they will teleport to.',
      'All enemies have a higher speed cap.',
      'View Upgrades page is easier to read.',
      'Enemies no longer use their own bundle drop chance, but instead use the difficulty drop chance.',
      'Reduced enemy score drop chances making it more difficult to get points.',
    ]
  },
  {
    version: 'v0.2.1',
    date: '2026-08-11',
    title: 'Added new boss: Arrow Head',
    changes: [
      'Added a new boss enemy with unique worm-like behavior and attacks.',
      'Changed how ricochete logic was programmed.'
    ]
  },
  {
    version: 'v0.2.0',
    date: '2026-08-04',
    title: 'More visual effects and balancing.',
    changes: [
      'Added new particle effects for upgrade bundles, player attacks, and enemies.',
      'Nerfed buckshot bullets (now functioning as intended where each pellet does 30% damage).'
    ]
  },
  {
    version: 'v0.1.9',
    date: '2026-08-03',
    title: 'Added new Particle System for visual effects.',
    changes: [
      'Added new particle system for visual effects.',
      'Added four examples in the base class.',
      'Added new particle effects for bullets and explosions.',
      'Added particles for enemy deaths.',
      'Changes explosion on kill base damage from 20 to 10.',
    ]
  },
  {
    version: 'v0.1.8',
    date: '2026-07-15',
    title: 'Huge server refactor.',
    changes: [
      'Enemies spawned from a split (square from octogon) do not drop bundles or points.',
      'Homing bullets refactor: Starts at base damage then decays over time. For each enemy hit, damage is dramatically deduced.',
      'Added new upgrades for the homing bullets.',
      'Reworked waves 21-26 which added wave 27.',
      'Fixed authentication when connected to the server.',
      'Greatly refactored and improved anti cheat to account for dashing, polygon, attack variant, and healing upgrades when connected to the server.',
      'Upgrades obtained from upgrade bundles do not save when quitting mid run when connected to the server.',
      'Improved syncing from the server and frontend with upgrade, enemy, projectile, and difficulty data.',
      'Removed visual upgrades.',
      'Added sound effects for buckshot bullets, player shield, and enemy attacks.',
      'Updated documentation on frontend',
    ]
  },
  {
    version: 'v0.1.7',
    date: '2026-06-28',
    title: 'Added Super Hexagon enemy',
    changes: [
      'Added a new enemy that has a shield and shoots projectiles.',
      'Added more waves: 24-26'
    ]
  },
  {
    version: 'v0.1.6',
    date: '2026-06-15',
    title: 'Added Buckshot Bullets upgrade',
    changes: [
      'Added a new bullet variant that acts like a shotgun.',
      'Also added three new upgrades that modify how it performs.',
      'Refactored how upgrade dependencies work to allow for more complex upgrade trees.'
    ]
  },
  {
    version: 'v0.1.5',
    date: '2026-06-02',
    title: 'Enemy changes',
    changes: [
      'Changed how enemies scale throughout waves.',
      'Super pentagon now detonates on death.'
    ]
  },
  {
    version: 'v0.1.4',
    date: '2026-06-01',
    title: 'minor enemy and upgrade changes',
    changes: [
      'Added more curses.',
      'Nerfed dash upgrades.',
      'Changes curses to be a 30% chance.',
      'Changed octogon to blue.',
      'Changed pentagon to orange and teleports when close to the player.'
    ]
  },
  {
    version: 'v0.1.3',
    date: '2026-06-01',
    title: 'More Boss Drops',
    changes: [
      'Boss drops multuple bundles on death',
      'Added a DifficultID enum to compare against'
    ]
  },
  {
    version: 'v0.1.2',
    date: '2026-05-29',
    title: 'Added Update Notes Page',
    changes: [
      'Added a new page to view update notes and changelog',
      'Update notes are now accessible from the main menu',
    ],
  },
  {
    version: 'v0.1.1',
    date: '2026-05-29',
    title: 'Drop Bundles & Audio Polish',
    changes: [
      'Enemies now drop upgrade bundles on death',
      'Explosions, projectile collisions, and enemy deaths no longer stack audio',
      'Boss no longer teleports too close to the player',
      'Added defense stat to the boss and reduced its health'
    ],
  },
  {
    version: 'v0.1.0',
    date: '2026-05-01',
    title: 'Initial Release',
    changes: [
      'Core gameplay loop: survive waves of polygon enemies',
      'Multiple attack types to be added',
      'Upgrade system with stat, effect, ability, and visual upgrades',
      'Online save system with account login',
      'Offline play mode',
    ],
  },
]

export default function UpdateNotesPage() {
  const navigate = useNavigate()

  return (
    <div className="w-full h-screen flex flex-col items-center py-16 px-4 bg-polygon-darker overflow-y-auto">
      <h1 className="text-4xl font-bold text-polygon-primary mb-2 tracking-wider">UPDATE NOTES</h1>
      <p className="text-gray-500 text-sm mb-10">Polygon development changelog</p>

      <button
        onClick={() => navigate('/')}
        className="mb-10 px-8 py-3 border-2 border-gray-600 text-gray-400 font-semibold rounded hover:border-gray-400 hover:text-white transition-all"
      >
        BACK TO MENU
      </button>

      <div className="w-full max-w-xl flex flex-col gap-6">
        {UPDATE_NOTES.map((note) => (
          <div
            key={note.version}
            className="border border-gray-700 rounded bg-gray-900/40 p-6"
          >
            <div className="flex items-baseline justify-between mb-1">
              <h2 className="text-polygon-primary font-bold text-lg">{note.version}</h2>
              <span className="text-gray-500 text-xs">{note.date}</span>
            </div>
            <h3 className="text-white font-semibold mb-3">{note.title}</h3>
            <ul className="flex flex-col gap-1.5">
              {note.changes.map((change, i) => (
                <li key={i} className="text-gray-300 text-sm flex gap-2">
                  <span className="text-polygon-primary mt-0.5">•</span>
                  <span>{change}</span>
                </li>
              ))}
            </ul>
          </div>
        ))}
      </div>
    </div>
  )
}
