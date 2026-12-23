import { Upgrade, type UpgradeDef } from '../../Upgrade'
import { UpgradeTargetID, UpgradeStatID, RarityID, UpgradeTypeID, AttackTypeID, IconID } from '../../../data/ID'

export const Intensity2Def: UpgradeDef = {
  id: "intensity_2",
  name: "Intensity II",
  description: "+50 laser range effectiveness",
  rarity: RarityID.Rare,
  upgradeType: UpgradeTypeID.StatModifier,
  cost: 20,
  targetClass: UpgradeTargetID.Laser,
  fieldInTargetClass: UpgradeStatID.DamageRange,
  value: 50,
  isMultiplier: false,
  specificAttackType: AttackTypeID.Laser,
  stackable: true,
  maxStacks: 2,
  icon: IconID.Frequency,
  tier: 2,
  upgradesTo: "intensity_3",
  dependentOn: [{ ids: [{id: "intensity_1", minStacks: 2 }] }, { ids: [{id: "polygon_upgrade", minStacks: 1 }] }]
}

export class Intensity2 extends Upgrade {}
