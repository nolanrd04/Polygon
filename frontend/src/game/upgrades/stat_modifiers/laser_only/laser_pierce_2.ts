import { Upgrade, type UpgradeDef } from '../../Upgrade'
import { UpgradeTargetID, UpgradeStatID, RarityID, UpgradeTypeID, IconID } from '../../../data/ID'

export const LaserPierce2Def: UpgradeDef = {
  id: "laser_pierce_2",
  name: "Piercing Shot II",
  description: "Lasers pierce +1 enemy",
  rarity: RarityID.Epic,
  upgradeType: UpgradeTypeID.StatModifier,
  cost: 10,
  targetClass: UpgradeTargetID.Laser,
  fieldInTargetClass: UpgradeStatID.Pierce,
  value: 1,
  specificAttackType: "laser",
  stackable: true,
  maxStacks: 2,
  icon: IconID.Pierce,
  tier: 2,
  upgradesTo: "laser_pierce_3",

  dependentOn: [{ ids: [{id: "polygon_upgrade", minStacks: 1}] }, { ids: [{id: "laser_pierce_1", minStacks: 1}] }],
}

export class LaserPierce2 extends Upgrade {}
