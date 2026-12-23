import { Upgrade, type UpgradeDef } from '../../Upgrade'
import { UpgradeTargetID, UpgradeStatID, RarityID, UpgradeTypeID, IconID } from '../../../data/ID'

export const LaserPierce1Def: UpgradeDef = {
  id: "laser_pierce_1",
  name: "Piercing Shot I",
  description: "Lasers pierce +1 enemy",
  rarity: RarityID.Rare,
  upgradeType: UpgradeTypeID.StatModifier,
  cost: 20,
  targetClass: UpgradeTargetID.Laser,
  fieldInTargetClass: UpgradeStatID.Pierce,
  value: 1,
  specificAttackType: "laser",
  stackable: true,
  maxStacks: 2,
  icon: IconID.Pierce,
  tier: 1,
  upgradesTo: "laser_pierce_2",
}

export class LaserPierce1 extends Upgrade {}
