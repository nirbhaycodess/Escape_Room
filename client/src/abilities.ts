export type AbilityId = 'ghost_dash' | 'ghost_antigrav' | 'survivor_flare';

export interface AbilitySlot {
  id: AbilityId;
  cooldownSec: number;
  remainingSec: number;
}

export function createAbilitySlot(id: AbilityId, cooldownSec: number): AbilitySlot {
  return { id, cooldownSec, remainingSec: 0 };
}

export function tickCooldowns(slots: AbilitySlot[], dt: number): void {
  for (const slot of slots) {
    if (slot.remainingSec > 0) {
      slot.remainingSec = Math.max(0, slot.remainingSec - dt);
    }
  }
}

export function tryTrigger(slot: AbilitySlot): boolean {
  if (slot.remainingSec > 0) return false;
  slot.remainingSec = slot.cooldownSec;
  return true;
}
