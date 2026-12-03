export interface GearTemplate {
  name: string;
  qty: string;
  qrCode: string;
  critical: boolean;
  needsCharge: boolean;
}

/** Minimum battery a device must have to leave camp, scaled by trip length. */
export function minBatteryFor(days: number) {
  return Math.min(0.95, 0.5 + days * 0.1);
}

/** Builds the gear list for a trip from its length, robot use and expected heat. */
export const CABLES = 'Charging cables (USB-C ×3, micro-USB, radio cradle, beacon dock, strap clip)';

export function generatePackList(days: number, withRobot: boolean, maxTempC: number): GearTemplate[] {
  // ~6 L/day baseline in desert, +1 L per degree above 35 °C, capped.
  const litersPerDay = Math.min(12, 6 + Math.max(0, maxTempC - 35));
  const water = Math.ceil(litersPerDay * days);
  const items: GearTemplate[] = [
    { name: 'Water', qty: `${water} L`, qrCode: 'ORBIT-WATER', critical: true, needsCharge: false },
    { name: 'Food rations', qty: `${days * 3} meals`, qrCode: 'ORBIT-FOOD', critical: true, needsCharge: false },
    { name: 'Oral rehydration salts', qty: `${days * 2} sachets`, qrCode: 'ORBIT-SALTS', critical: true, needsCharge: false },
    { name: 'VHF radio', qty: '1', qrCode: 'ORBIT-RADIO', critical: true, needsCharge: true },
    { name: 'Satellite phone', qty: '1', qrCode: 'ORBIT-SATPHONE', critical: true, needsCharge: true },
    { name: 'GPS distress beacon', qty: '1', qrCode: 'ORBIT-BEACON', critical: true, needsCharge: true },
    { name: 'First-aid kit', qty: '1', qrCode: 'ORBIT-FIRSTAID', critical: true, needsCharge: false },
    { name: 'Snake-bite kit', qty: '1', qrCode: 'ORBIT-SNAKEKIT', critical: true, needsCharge: false },
    { name: 'Headlamp', qty: '1', qrCode: 'ORBIT-HEADLAMP', critical: false, needsCharge: true },
    { name: 'Sun protection (hat, SPF 50, glasses)', qty: '1 set', qrCode: 'ORBIT-SUN', critical: true, needsCharge: false },
    { name: 'Power bank', qty: `${Math.ceil(days / 2)}`, qrCode: 'ORBIT-POWERBANK', critical: false, needsCharge: true },
    // Without the right cable a charged device is dead weight after a day: critical as soon as one is packed.
    { name: CABLES, qty: '1 set', qrCode: 'ORBIT-CABLES', critical: true, needsCharge: false },
  ];
  if (withRobot) {
    items.push(
      { name: 'QrX16 remote', qty: '1', qrCode: 'ORBIT-QRX16-REMOTE', critical: true, needsCharge: true },
      { name: 'QrX16 tool kit', qty: '1', qrCode: 'ORBIT-QRX16-TOOLS', critical: false, needsCharge: false },
    );
  }
  if (days >= 2) {
    items.push({ name: 'Bivouac kit', qty: '1', qrCode: 'ORBIT-BIVOUAC', critical: true, needsCharge: false });
  }
  return items;
}
