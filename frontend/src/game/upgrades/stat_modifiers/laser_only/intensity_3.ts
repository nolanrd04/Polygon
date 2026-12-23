import { Upgrade, type UpgradeDef } from '../../Upgrade'
import { UpgradeTargetID, UpgradeStatID, RarityID, UpgradeTypeID, AttackTypeID, IconID } from '../../../data/ID'

export const Intensity3Def: UpgradeDef = {
  id: "intensity_3",
  name: "Intensity III",
  description: "+75 laser range effectiveness",
  rarity: RarityID.Epic,
  upgradeType: UpgradeTypeID.StatModifier,
  cost: 10,
  targetClass: UpgradeTargetID.Laser,
  fieldInTargetClass: UpgradeStatID.DamageRange,
  value: 75,
  isMultiplier: false,
  specificAttackType: AttackTypeID.Laser,
  stackable: true,
  maxStacks: 2,
  icon: IconID.Frequency,
  tier: 3,
  upgradesTo: "intensity_4",
  dependentOn: [{ ids: [{id: "intensity_2", minStacks: 2 }] }, { ids: [{id: "polygon_upgrade", minStacks: 1 }] }]
}

export class Intensity3 extends Upgrade {}
