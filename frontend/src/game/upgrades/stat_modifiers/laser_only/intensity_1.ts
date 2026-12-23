import { Upgrade, type UpgradeDef } from '../../Upgrade'
import { UpgradeTargetID, UpgradeStatID, RarityID, UpgradeTypeID, AttackTypeID, IconID } from '../../../data/ID'

export const Intensity1Def: UpgradeDef = {
  id: "intensity_1",
  name: "Intensity I",
  description: "+25 laser range effectiveness",
  rarity: RarityID.Uncommon,
  upgradeType: UpgradeTypeID.StatModifier,
  cost: 60,
  targetClass: UpgradeTargetID.Laser,
  fieldInTargetClass: UpgradeStatID.DamageRange,
  value: 25,
  isMultiplier: false,
  specificAttackType: AttackTypeID.Laser,
  stackable: true,
  maxStacks: 4,
  icon: IconID.Frequency,
  tier: 1,
  upgradesTo: "intensity_2",
}

export class Intensity1 extends Upgrade {}
