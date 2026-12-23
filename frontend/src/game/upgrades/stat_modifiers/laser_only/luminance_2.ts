import { Upgrade, type UpgradeDef } from '../../Upgrade'
import { UpgradeTargetID, UpgradeStatID, RarityID, UpgradeTypeID, AttackTypeID, IconID } from '../../../data/ID'

export const LaserDamage2Def: UpgradeDef = {
  id: "laser_damage_2",
  name: "Luminance",
  // damage is calculated on the basis of bullet's damage (+1, +4, +8, +16, +35) Bullet.ts's base dps is around 33, so dps for other classes should be
  // normalized to that. Each damage tier should be calculated based on the percent of base damage:
  // tier   | bullet (base 10)  | laser (base 15) | % of base   |
  // 1      |       +1          |       +1.5      |     10%     |
  // 2      |       +4          |       +6        |     40%     |
  // 3      |       +8          |       +12       |     80%     |
  // 4      |       +16         |       +24       |    160%     |
  // 5      |       +35         |       +52.5     |    350%     |
  //
  // However, because the laser will have different damage scaling upgrades, like pierce, projectile size, and attack speed, the damage values will be
  // slightly less than their above calculated values.
  description: "+5.4 laser damage",
  rarity: RarityID.Uncommon,
  upgradeType: UpgradeTypeID.StatModifier,
  cost: 60,
  targetClass: UpgradeTargetID.Laser,
  fieldInTargetClass: UpgradeStatID.Damage,
    // damage is calculated on the basis of bullet's damage (+1, +4, +8, +16, +35) Bullet.ts's base dps is around 33, so dps for other classes should be
  // normalized to that. Each damage tier should be calculated based on the percent of base damage:
  // tier   | bullet (base 10)  | laser (base 15) | % of base   |
  // 1      |       +1          |       +1.5      |     10%     |
  // 2      |       +4          |       +6        |     40%     |
  // 3      |       +8          |       +12       |     80%     |
  // 4      |       +16         |       +24       |    160%     |
  // 5      |       +35         |       +52.5     |    350%     |
  //
  // However, because the laser will have different damage scaling upgrades, like pierce, projectile size, and attack speed, the damage values will be
  // slightly less than their above calculated values.
  value: 5.4,
  isMultiplier: false,
  specificAttackType: AttackTypeID.Laser,
  stackable: true,
  maxStacks: 99999,
  icon: IconID.Luminance,
}

export class LaserDamage2 extends Upgrade {}
