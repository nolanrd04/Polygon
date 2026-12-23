import { Upgrade, type UpgradeDef } from '../../Upgrade'
import { AttackTypeID, IconID, RarityID, UpgradeTypeID } from '../../../data/ID'

// Ricochet bounce logic is handled in the projectile classes this upgrade
// applies to, not here - each checks
// UpgradeEffectSystem.hasEffect(UpgradeEffectID.Ricochet) in its own
// OnObstacleCollide() override. See Bullet.ts (Bullet, ExplosiveBullet,
// BuckshotPellet).
export const Reflection1Def: UpgradeDef = {
  id: "reflection_1",
  name: "Reflection I",
  description: "Laser beams reflect off surfaces +1 times.",
  rarity: RarityID.Rare,
  upgradeType: UpgradeTypeID.Effect,
  cost: 20,
  effect: "ricochet",
  effectValue: 1,
  stackable: true,
  maxStacks: 2,
  icon: IconID.Ricochet,
  specificAttackType: AttackTypeID.Laser,
}

export class Reflection1 extends Upgrade {}
