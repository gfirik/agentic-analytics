// Made-up sales of a trading company, for a first look without a file: one whole year, one customer who stops buying in autumn.
const CUSTOMERS = ["Lotus Shop", "City Mart", "Bright Hotel", "Hill Store", "Oak Office"];
const PRODUCTS = [
  ["Batteries", 24],
  ["Light bulbs", 11],
  ["Notebooks", 17],
  ["Paper towels", 6],
] as const;

export function sampleFile(): File {
  const rows = ["date,customer,product,quantity,amount"];
  for (let m = 1; m <= 12; m++) {
    const days = new Date(Date.UTC(2025, m, 0)).getUTCDate();
    for (const [c, customer] of CUSTOMERS.entries()) {
      if (customer === "Bright Hotel" && m > 10) continue;
      // Up to the last day of the month, so December counts as a whole month.
      for (const [p, [product, price]] of PRODUCTS.entries())
        for (const day of [4 + c, days - c]) {
          const quantity = 6 + ((m * 5 + c * 3 + p * 7 + day) % 9) + (c === 2 ? 6 : 0) - (product === "Batteries" && m > 8 ? 4 : 0);
          rows.push(
            `2025-${String(m).padStart(2, "0")}-${String(day).padStart(2, "0")},${customer},${product},${quantity},${quantity * price}`,
          );
        }
    }
  }
  return new File([`${rows.join("\n")}\n`], "sample-sales.csv", { type: "text/csv" });
}
