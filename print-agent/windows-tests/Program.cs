using System.Reflection;
using System.Text.Json;
using RestaurantPos.PrintBridge;

var render = typeof(PrintService).Assembly.GetType("RestaurantPos.PrintBridge.BackgroundPrintWorker")!
    .GetMethod("Render", BindingFlags.NonPublic | BindingFlags.Static)!;

void Check(bool condition, string message)
{
    if (!condition) throw new Exception(message);
}

List<ThermalLine> Render(string json, int width, string type)
{
    using var document = JsonDocument.Parse(json);
    var payload = document.RootElement;
    var items = payload.GetProperty("lines").EnumerateArray().ToArray();
    return (List<ThermalLine>)render.Invoke(null, [payload, items, width, type])!;
}

const string sample = """
{
  "businessName":"Panacea", "outlet":"Main Dining", "title":"RECEIPT",
  "reference":"BILL-12", "order":"ORD-9", "table":"VIP3", "tableSection":"VIP",
  "serviceMode":"DINE_IN", "waiterName":"Karthik", "covers":4,
  "subtotal":120, "discount":5, "tax":6, "rounding":-0.25, "total":120.75,
  "extraCharges":[{"name":"Service Charge", "rate":7.5, "amount":10}],
  "payments":[{"methodLabel":"UPI", "amount":120.75}],
  "lines":[{"name":"A very long dish name that must wrap safely", "quantity":2,
    "unitPrice":55, "total":110, "variant":"Large", "notes":"Less spicy"}]
}
""";

foreach (int width in new[] { 32, 48 })
{
    var manual = Render(sample.Replace("DINE_IN","OPEN_BILL"), width, "BILL");
    Check(manual.Any(line => line.Cells?.Any(cell => cell.Text == "OPEN BILL") == true), "Manual bill heading missing.");
    Check(!manual.Any(line => line.Cells?.Any(cell => cell.Text.StartsWith("Table ") || cell.Text.StartsWith("Pax ")) == true), "Manual bill has table details.");
    var bill = Render(sample, width, "BILL");
    Check(bill.Count(line => line.Rule) >= 5, "Bill must have solid rule markers.");
    Check(bill.Any(line => line.Bold && line.LeftText == "Grand Total"), "Grand total must be prominent.");
    Check(bill.Any(line => line.LeftText?.Contains("Service Charge") == true), "Service charge missing.");
    Check(bill.Any(line => line.LeftText == "Round off"), "Round off missing.");
    Check(bill.Any(line => line.LeftText == "Paid via UPI"), "Payment missing.");
    Check(bill.Any(line => line.Cells?.Any(cell => cell.Text.Contains("very long dish")) == true), "Long item lost.");
    var kot = Render(sample, width, "KOT");
    Check(kot.Any(line => line.Text.Contains("TABLE") && line.Bold), "Table heading missing.");
    Check(kot.Any(line => line.Cells?.Any(cell => cell.Text.Contains("VERY LONG DISH")) == true), "KOT item missing.");
    Check(kot.Any(line => line.Text.Contains("Less spicy")), "Kitchen note missing.");
    Check(kot.Any(line => line.Cells?.Any(cell => cell.Text == "TOTAL QTY") == true), "KOT quantity missing.");
    Console.WriteLine($"Classic bill and KOT layout checks passed at {(width == 32 ? 58 : 80)} mm.");
}
