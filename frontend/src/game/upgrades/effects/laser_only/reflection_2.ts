import { Upgrade, type UpgradeDef } from '../../Upgrade'
import { AttackTypeID, IconID, RarityID, UpgradeTypeID } from '../../../data/ID'

// Ricochet bounce logic is handled in the projectile classes this upgrade
// applies to, not here - each checks
// UpgradeEffectSystem.hasEffect(UpgradeEffectID.Ricochet) in its own
// OnObstacleCollide() override. See Bullet.ts (Bullet, ExplosiveBullet,
// BuckshotPellet).
export const Reflection2Def: UpgradeDef = {
  id: "reflection_2",
  name: "Reflection II",
  description: "Laser beams reflect off surfaces +1 times.",
  rarity: RarityID.Epic,
  upgradeType: UpgradeTypeID.Effect,
  cost: 10,
  effect: "ricochet",
  effectValue: 1,
  stackable: true,
  maxStacks: 3,
  icon: IconID.Ricochet,
  dependentOn: [{ ids: [{id: "reflection_1", minStacks: 1}] }, { ids: [{id: "polygon_upgrade", minStacks: 2}] }],
  specificAttackType: AttackTypeID.Laser,
}

export class Reflection2 extends Upgrade {}
