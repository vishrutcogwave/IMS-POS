using System.Drawing;
using System.Reflection;
using System.Text.Json;
using RestaurantPos.PrintBridge;

RoutingTests.Run();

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
    Check(bill.Any(line => line.Bold && line.Text.Contains("very long dish")), "Long item lost.");
    var kot = Render(sample, width, "KOT");
    Check(kot.Any(line => line.Text.Contains("TABLE") && line.Bold), "Table heading missing.");
    Check(kot.Any(line => line.Cells?.Any(cell => cell.Text.Contains("VERY LONG DISH")) == true), "KOT item missing.");
    Check(kot.Any(line => line.Text.Contains("Less spicy")), "Kitchen note missing.");
    Check(kot.Any(line => line.Cells?.Any(cell => cell.Text == "TOTAL QTY") == true), "KOT quantity missing.");
    Console.WriteLine($"Classic bill and KOT layout checks passed at {(width == 32 ? 58 : 80)} mm.");
}

var draw = typeof(PrintService).GetMethod("DrawReceiptPage", BindingFlags.NonPublic | BindingFlags.Static)!;
foreach (var width in new[] { 32, 48 })
{
    var sampleBill=sample.Replace("\"notes\":\"Less spicy\"", "\"tax_rate\":5,\"tax\":6").Replace("\"reference\":", "\"createdAt\":\"2026-12-16T09:00:00Z\",\"reference\":");
    var receipt = Render(sampleBill.Replace("\"UPI\"", "\"UPI\", \"reference\":\"ref-123\""),width,"BILL");
    Check(receipt.Any(row => row.Text == "Ref: ref-123"),"Missing payment reference");
    Check(receipt.Any(row=>row.Cells?.Select(c=>c.Text).SequenceEqual(new[]{"Qty.","Price","Amount"})==true),"Missing item labels");
    Check(receipt.Any(row=>row.Cells?.Select(c=>c.Text).SequenceEqual(new[]{"2","₹55.00","₹110.00"})==true),"Missing item values");
    Check(receipt.Any(line=>line.LeftText=="CGST @ 2.5%" && line.RightText=="₹3.00"),"CGST missing");
    Check(receipt.Any(line=>line.LeftText=="SGST @ 2.5%" && line.RightText=="₹3.00"),"SGST missing");
    Check(receipt.Any(line=>line.LeftText=="Grand Total" && line.RightText=="₹120.75"),"Wrong grand total");
    var unpaid=sampleBill.Replace("Panacea","Panacea Lounge Cocktail Bar").Replace("\"payments\":[{\"methodLabel\":\"UPI\", \"amount\":120.75}]", "\"paymentQrPayload\":\"upi://pay?pa=test@upi&am=120.75&cu=INR\"");
    Check(Render(unpaid,width,"BILL").All(row=>row.QrPayload==null),"QR on paid receipt");
    var preview=Render(unpaid,width,"BILL_PREVIEW");
    var fromBrowser=JsonSerializer.Deserialize<DocumentPayload>(
        "{\"billType\":\"BILL_PREVIEW\",\"bill\":"+unpaid+"}",new JsonSerializerOptions(JsonSerializerDefaults.Web))!;
    var direct=render.DeclaringType!.GetMethod("RenderBill",BindingFlags.NonPublic|BindingFlags.Static)!
        .Invoke(null,[fromBrowser,width==32?"MM58":"MM80"]);
    Check(JsonSerializer.Serialize(direct)==JsonSerializer.Serialize(preview),"Direct and background print layouts differ");
    Check(preview.Count(row=>row.QrPayload!=null)==1,"Missing unpaid QR");
    var stacked=Render("""
    {
      "businessName":"Panacea Lounge Cocktail Bar","outlet":"Panacea Lounge Cocktail Bar Dining",
      "address":"No. 310/315, Varthur hobli, Kadubeesanahalli, Bengaluru, Karnataka, 560103",
      "taxNumber":"29AAWFT9064B1ZJ","title":"RECEIPT","createdAt":"2026-12-16T12:39:00Z",
      "reference":"BILL-1","order":"ORD-000036","table":"VIP1","tableSection":"VIP",
      "serviceMode":"DINE_IN","waiterName":"Harry","covers":1,"change":0,
      "subtotal":1585.63,"tax":42.50,"rounding":-0.13,"total":1628,
      "extraCharges":[{"name":"Service Charges","rate":7.5,"amount":110.63}],
      "payments":[{"methodLabel":"Cash","amount":1628}],
      "lines":[{"name":"Bangalore Rasam Minestrone","quantity":1,"unitPrice":175,"total":183.75},
        {"name":"100 Pipers 12 Years","variant":"30ML","quantity":1,"unitPrice":350,"total":350},
        {"name":"Black Pepper & Chicken","quantity":1,"unitPrice":350,"total":367.50},
        {"name":"100 Pipers","variant":"30ML","quantity":1,"unitPrice":275,"total":275},
        {"name":"Chicken Popcorn","quantity":1,"unitPrice":325,"total":341.25}]
    }
    """,width,"BILL");
    Check(stacked.Count(line=>line.Cells?.First().Text=="Qty.")==5,"Every item needs its own labels");
    Check(stacked.Any(line=>line.LeftText=="Grand Total" && line.RightText=="₹1,628.00"),"Wrong total");
    foreach(var (rows,name) in new[]{(receipt,"paid"),(preview,"unpaid"),(stacked,"stacked")})
    {
        int dots=width==32?189:283;
        using var bitmap=new Bitmap(dots+20,1200);
        bitmap.SetResolution(100,100);
        using var g=Graphics.FromImage(bitmap);
        g.Clear(Color.White);
        g.TextRenderingHint=System.Drawing.Text.TextRenderingHint.SingleBitPerPixelGridFit;
        var area=new RectangleF(10,8,dots,1180);
        var next=(int)draw.Invoke(null,[g,area,rows,0,width,"NORMAL"])!;
        Check(next==rows.Count,"Incomplete page");
        for(int y=0;y<bitmap.Height;y++)
            Check(bitmap.GetPixel(7,y).R==255 && bitmap.GetPixel(dots+13,y).R==255,"Outside print area");
        if(Environment.GetEnvironmentVariable("POS_TEST_PROOFS") is string folder)
        {
            int end=bitmap.Height-1;
            while(end>0 && Enumerable.Range(0,bitmap.Width).All(x=>bitmap.GetPixel(x,end).R==255)) end--;
            Check(end>100,"Blank output");
            using var proof=bitmap.Clone(new Rectangle(0,0,bitmap.Width,Math.Min(end+12,bitmap.Height)),bitmap.PixelFormat);
            proof.Save(Path.Combine(folder,$"{name}-{(width==32?58:80)}.png"),System.Drawing.Imaging.ImageFormat.Png);
        }
    }
}
