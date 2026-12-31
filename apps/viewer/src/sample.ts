// A made-up shop's sales, for a first look without a file: one year, one customer who stops buying in autumn.
const CUSTOMERS = ["Lotus Shop", "City Mart", "Bright Pharmacy", "Hill Store", "Oak Market"];
const PRODUCTS = [
  ["Coffee", 24],
  ["Tea", 11],
  ["Honey", 17],
  ["Sugar", 6],
] as const;

export function sampleFile(): File {
  const rows = ["date,customer,product,quantity,amount"];
  for (let m = 1; m <= 12; m++)
    for (const [c, customer] of CUSTOMERS.entries()) {
      if (customer === "Bright Pharmacy" && m > 10) continue;
      for (const [p, [product, price]] of PRODUCTS.entries())
        for (const day of [4 + c, 18 + c]) {
          const quantity = 6 + ((m * 5 + c * 3 + p * 7 + day) % 9) + (c === 2 ? 6 : 0) - (product === "Coffee" && m > 8 ? 4 : 0);
          rows.push(
            `2025-${String(m).padStart(2, "0")}-${String(day).padStart(2, "0")},${customer},${product},${quantity},${quantity * price}`,
          );
        }
    }
  return new File([`${rows.join("\n")}\n`], "sample-shop-sales.csv", { type: "text/csv" });
}
