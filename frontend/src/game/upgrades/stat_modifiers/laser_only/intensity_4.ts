import { Upgrade, type UpgradeDef } from '../../Upgrade'
import { UpgradeTargetID, UpgradeStatID, RarityID, UpgradeTypeID, AttackTypeID, IconID } from '../../../data/ID'

export const Intensity4Def: UpgradeDef = {
  id: "intensity_4",
  name: "Intensity IV",
  description: "+100 laser range effectiveness",
  rarity: RarityID.Legendary,
  upgradeType: UpgradeTypeID.StatModifier,
  cost: 5,
  targetClass: UpgradeTargetID.Laser,
  fieldInTargetClass: UpgradeStatID.DamageRange,
  value: 100,
  isMultiplier: false,
  specificAttackType: AttackTypeID.Laser,
  stackable: false,
  maxStacks: 1,
  icon: IconID.Frequency,
  tier: 4,
  dependentOn: [{ ids: [{id: "intensity_3", minStacks: 2 }] }, { ids: [{id: "polygon_upgrade", minStacks: 2 }] }]
}

export class Intensity4 extends Upgrade {}
