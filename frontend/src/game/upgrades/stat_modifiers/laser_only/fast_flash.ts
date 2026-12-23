import { Upgrade, type UpgradeDef } from '../../Upgrade'
import { UpgradeTargetID, UpgradeStatID, RarityID, UpgradeTypeID, IconID } from '../../../data/ID'

export const FastFlashDef: UpgradeDef = {
  id: "fast_flash",
  name: "Fast Flash",
  description: "Increases laser fire rate",
  rarity: RarityID.Epic,
  upgradeType: UpgradeTypeID.StatModifier,
  cost: 10,
  targetClass: UpgradeTargetID.Laser,
  fieldInTargetClass: UpgradeStatID.Cooldown,
  value: -50,
  specificAttackType: "laser",
  stackable: true,
  maxStacks: 3,
  icon: IconID.FastFlash,
  tier: 1,
}

export class FastFlash extends Upgrade {}
