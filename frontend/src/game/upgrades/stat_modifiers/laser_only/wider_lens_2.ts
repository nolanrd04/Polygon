import { Upgrade, type UpgradeDef } from '../../Upgrade'
import { UpgradeTargetID, UpgradeStatID, RarityID, UpgradeTypeID, AttackTypeID, IconID } from '../../../data/ID'

export const WiderLens2Def: UpgradeDef = {
  id: "wider_lens_2",
  name: "Wider Lens II",
  description: "+1 laser width",
  rarity: RarityID.Rare,
  upgradeType: UpgradeTypeID.StatModifier,
  cost: 20,
  targetClass: UpgradeTargetID.Laser,
  fieldInTargetClass: UpgradeStatID.LaserThickness,
  value: 1,
  isMultiplier: false,
  specificAttackType: AttackTypeID.Laser,
  stackable: true,
  maxStacks: 2,
  icon: IconID.WiderLens,
    dependentOn: [{ ids: [{id: "wider_lens_1", minStacks: 2}] }],

}

export class WiderLense2 extends Upgrade {}
