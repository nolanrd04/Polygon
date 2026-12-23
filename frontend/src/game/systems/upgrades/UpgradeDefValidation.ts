import { UPGRADE_REGISTRY } from '../../upgrades'
import { UpgradeTargetID, UpgradeTypeID } from '../../data/ID'
import { Bullet } from '../../entities/projectiles/player_projectiles/Bullet'
import { Laser } from '../../entities/projectiles/player_projectiles/Laser'

/**
 * Load-time check for declarative stat_modifier defs: probes a fresh class
 * instance per projectile target and flags any def whose fieldInTargetClass
 * isn't a numeric field on it. This is the keyof check TypeScript can't run
 * on JSON-serializable defs — a wrong stat id is a startup console.error
 * here instead of a silently inert modifier.
 *
 * Only projectile-family targets are probed; Player/Attack-targeted stats
 * resolve through their own explicit read paths. Adding a new projectile
 * target (zapper, flamer, ...) means adding one probe line.
 */
const PROBES: Array<{ target: UpgradeTargetID; make: () => object }> = [
  {
    target: UpgradeTargetID.Bullet,
    make: () => {
      const probe = new Bullet()
      probe.SetDefaults()
      return probe
    },
  },
  {
    target: UpgradeTargetID.Laser,
    make: () => {
      const probe = new Laser()
      probe.SetDefaults()
      return probe
    },
  },
]

let validated = false

/** Idempotent — safe to call from every scene boot. */
export function validateStatModifierDefs(): void {
  if (validated) return
  validated = true

  for (const { target, make } of PROBES) {
    const probe = make()
    for (const { def } of Object.values(UPGRADE_REGISTRY)) {
      if (def.upgradeType !== UpgradeTypeID.StatModifier || def.targetClass !== target) continue
      const field = def.fieldInTargetClass
      if (!field || !(field in probe) || typeof (probe as Record<string, unknown>)[field] !== 'number') {
        console.error(
          `stat_modifier '${def.id}': fieldInTargetClass '${field}' is not a numeric field on '${target}' — modifier has no effect`
        )
      }
    }
  }
}
