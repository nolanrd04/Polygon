import { Upgrade, type UpgradeDef } from '../../Upgrade'
import { UpgradeTargetID, UpgradeStatID, RarityID, UpgradeTypeID, IconID } from '../../../data/ID'

export const LaserPierce3Def: UpgradeDef = {
  id: "laser_pierce_3",
  name: "Piercing Shot III",
  description: "Lasers pierce +1 enemy",
  rarity: RarityID.Legendary,
  upgradeType: UpgradeTypeID.StatModifier,
  cost: 5,
  targetClass: UpgradeTargetID.Laser,
  fieldInTargetClass: UpgradeStatID.Pierce,
  value: 1,
  specificAttackType: "laser",
  stackable: true,
  maxStacks: 2,
  icon: IconID.Pierce,
  tier: 3,

  dependentOn: [{ ids: [{id: "polygon_upgrade", minStacks: 2}] }, { ids: [{id: "laser_pierce_2", minStacks: 1}] }],
}

export class LaserPierce3 extends Upgrade {}
