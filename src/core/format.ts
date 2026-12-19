/**
 * Unit conversion and formatting utility.
 * Internal data is always integer micrometers (µm).
 */
export const UnitConverter = {
  /**
   * Parse a user-provided string into a strictly rounded integer µm.
   * Handles both mm and µm input modes.
   */
  parseInput(value: string, unit: 'mm' | 'um'): number {
    const floatVal = parseFloat(value);
    if (isNaN(floatVal)) return 0;
    return unit === 'mm' ? Math.round(floatVal * 1000) : Math.round(floatVal);
  },

  /**
   * Format a µm value for display in the given unit.
   * mm: 3 decimal places (e.g. "1.500")
   * um: integer (e.g. "1500")
   */
  formatOutput(um: number, unit: 'mm' | 'um', withSymbol = false): string {
    if (unit === 'mm') {
      const val = (um / 1000).toFixed(3);
      return withSymbol ? `${val} mm` : val;
    } else {
      const val = Math.round(um).toString();
      return withSymbol ? `${val}µm` : val;
    }
  },

  /** Parse an area entered in mm² or µm² into integer µm². */
  parseArea(value: string, unit: 'mm' | 'um'): number {
    const floatVal = parseFloat(value);
    if (isNaN(floatVal)) return 0;
    return unit === 'mm' ? Math.round(floatVal * 1e6) : Math.round(floatVal);
  },

  /**
   * Format an area given in µm² as mm² or µm² (integer).
   * mm² uses 6 decimals (1 µm² resolution), with trailing zeros trimmed down to
   * a minimum of 4 decimals (0.0015 -> "0.0015", 1460 µm² -> "0.00146", 250000 -> "0.2500").
   */
  formatArea(um2: number, unit: 'mm' | 'um', withSymbol = false): string {
    if (unit === 'mm') {
      let val = (um2 / 1e6).toFixed(6);
      val = val.replace(/(\.\d{4})(\d*?)0+$/, '$1$2');
      return withSymbol ? `${val} mm²` : val;
    }
    const val = Math.round(um2).toString();
    return withSymbol ? `${val}µm²` : val;
  },
};

/** @deprecated Use UnitConverter.formatOutput(um, 'mm', true) */
export function fmtMm(um: number, decimals = 3): string {
  return (um / 1000).toFixed(decimals) + ' mm';
}

/** @deprecated Use UnitConverter.formatOutput(um, 'mm', false) */
export function fmtMmBare(um: number, decimals = 3): string {
  return (um / 1000).toFixed(decimals);
}
