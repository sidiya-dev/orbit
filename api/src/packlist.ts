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
export const CABLES = 'Câbles de charge (USB-C ×3, micro-USB, socle radio, station de la balise, pince de la ceinture)';

export function generatePackList(days: number, withRobot: boolean, maxTempC: number): GearTemplate[] {
  // ~6 L/day baseline in desert, +1 L per degree above 35 °C, capped.
  const litersPerDay = Math.min(12, 6 + Math.max(0, maxTempC - 35));
  const water = Math.ceil(litersPerDay * days);
  const items: GearTemplate[] = [
    { name: 'Eau', qty: `${water} L`, qrCode: 'ORBIT-WATER', critical: true, needsCharge: false },
    { name: 'Rations', qty: `${days * 3} repas`, qrCode: 'ORBIT-FOOD', critical: true, needsCharge: false },
    { name: 'Sels de réhydratation orale', qty: `${days * 2} sachets`, qrCode: 'ORBIT-SALTS', critical: true, needsCharge: false },
    { name: 'Radio VHF', qty: '1', qrCode: 'ORBIT-RADIO', critical: true, needsCharge: true },
    { name: 'Téléphone satellite', qty: '1', qrCode: 'ORBIT-SATPHONE', critical: true, needsCharge: true },
    { name: 'Balise de détresse GPS', qty: '1', qrCode: 'ORBIT-BEACON', critical: true, needsCharge: true },
    { name: 'Trousse de secours', qty: '1', qrCode: 'ORBIT-FIRSTAID', critical: true, needsCharge: false },
    { name: 'Kit anti-venin', qty: '1', qrCode: 'ORBIT-SNAKEKIT', critical: true, needsCharge: false },
    { name: 'Lampe frontale', qty: '1', qrCode: 'ORBIT-HEADLAMP', critical: false, needsCharge: true },
    { name: 'Protection solaire (chapeau, SPF 50, lunettes)', qty: '1 lot', qrCode: 'ORBIT-SUN', critical: true, needsCharge: false },
    { name: 'Batterie externe', qty: `${Math.ceil(days / 2)}`, qrCode: 'ORBIT-POWERBANK', critical: false, needsCharge: true },
    // Without the right cable a charged device is dead weight after a day: critical as soon as one is packed.
    { name: CABLES, qty: '1 lot', qrCode: 'ORBIT-CABLES', critical: true, needsCharge: false },
  ];
  if (withRobot) {
    items.push(
      { name: 'Télécommande QrX16', qty: '1', qrCode: 'ORBIT-QRX16-REMOTE', critical: true, needsCharge: true },
      { name: 'Caisse à outils QrX16', qty: '1', qrCode: 'ORBIT-QRX16-TOOLS', critical: false, needsCharge: false },
    );
  }
  if (days >= 2) {
    items.push({ name: 'Kit bivouac', qty: '1', qrCode: 'ORBIT-BIVOUAC', critical: true, needsCharge: false });
  }
  return items;
}
