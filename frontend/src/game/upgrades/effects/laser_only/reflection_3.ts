import { Upgrade, type UpgradeDef } from '../../Upgrade'
import { AttackTypeID, IconID, RarityID, UpgradeTypeID } from '../../../data/ID'

// Ricochet bounce logic is handled in the projectile classes this upgrade
// applies to, not here - each checks
// UpgradeEffectSystem.hasEffect(UpgradeEffectID.Ricochet) in its own
// OnObstacleCollide() override. See Bullet.ts (Bullet, ExplosiveBullet,
// BuckshotPellet).
export const Reflection3Def: UpgradeDef = {
  id: "reflection_3",
  name: "Reflection III",
  description: "Laser beams reflect off surfaces +1 times.",
  rarity: RarityID.Legendary,
  upgradeType: UpgradeTypeID.Effect,
  cost: 5,
  effect: "ricochet",
  effectValue: 1,
  stackable: true,
  maxStacks: 2,
  icon: IconID.Ricochet,
  dependentOn: [{ ids: [{id: "reflection_2", minStacks: 1}] }, { ids: [{id: "polygon_upgrade", minStacks: 4}] }],
  specificAttackType: AttackTypeID.Laser,
}

export class Reflection3 extends Upgrade {}
