import { Upgrade, type UpgradeDef } from '../../Upgrade'
import { UpgradeTargetID, UpgradeStatID, RarityID, UpgradeTypeID, AttackTypeID, IconID } from '../../../data/ID'

export const WiderLens1Def: UpgradeDef = {
  id: "wider_lens_1",
  name: "Wider Lens I",
  description: "+0.5 laser width",
  rarity: RarityID.Uncommon,
  upgradeType: UpgradeTypeID.StatModifier,
  cost: 60,
  targetClass: UpgradeTargetID.Laser,
  fieldInTargetClass: UpgradeStatID.LaserThickness,
  value: 0.5,
  isMultiplier: false,
  specificAttackType: AttackTypeID.Laser,
  stackable: true,
  maxStacks: 3,
  icon: IconID.WiderLens,
}

export class WiderLens1 extends Upgrade {}
