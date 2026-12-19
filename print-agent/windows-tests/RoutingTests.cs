
using System.Reflection;
using System.Text.Json;
using RestaurantPos.PrintBridge;

internal static class RoutingTests
{
    public static void Run()
    {
        var worker = typeof(PrintService).Assembly.GetType("RestaurantPos.PrintBridge.BackgroundPrintWorker")!;
        const BindingFlags flags = BindingFlags.Static | BindingFlags.NonPublic;
        var plan = worker.GetMethod("BuildPlan", flags)!;
        var matches = worker.GetMethod("MatchesAssignments", flags)!;
        var ids = Enumerable.Range(0, 39).Select(_ => Guid.NewGuid().ToString()).ToArray();
        var categories = ids.ToDictionary(id => id, _ => "Bill");
        var json = new JsonSerializerOptions(JsonSerializerDefaults.Web);
        object Routes() => JsonSerializer.Deserialize(JsonSerializer.Serialize(new {
            printers = new[] { new {name="Bill"}, new {name="Kitchen"} }, bills = new[]{"Bill"}, categories
        }), plan.GetParameters()[0].ParameterType, json)!;
        var lines = ids.Select((id, index) => index % 2 == 0
            ? JsonSerializer.SerializeToElement(new {categoryId=id})
            : JsonSerializer.SerializeToElement(new {category_id=id})).ToArray();
        Array Build(string type, JsonElement[] items, object? original = null)
        {
            var job = JsonSerializer.SerializeToElement(new {document_type=type,original_plan=original});
            return (Array)plan.Invoke(null, [Routes(),job,items,"Default"])!;
        }
        void Expect(Array deliveries, string[] expected)
        {
            var actual = new string[expected.Length];
            foreach (var delivery in JsonSerializer.SerializeToElement(deliveries,json).EnumerateArray())
                foreach (var index in delivery.GetProperty("lines").EnumerateArray())
                {
                    int i = index.GetInt32();
                    if (actual[i] != null) throw new Exception("Duplicate delivery");
                    actual[i] = delivery.GetProperty("printer").GetString()!;
                }
            if (!actual.SequenceEqual(expected)) throw new Exception("Incorrect printer: "+string.Join(",",actual));
        }
        foreach (var type in new[]{"KOT","KOT_CANCEL","KOT_NC"})
            Expect(Build(type,lines),ids.Select(_=>"Bill").ToArray());
        categories[ids[1]] = "Kitchen";
        Expect(Build("KOT",lines[..3]),["Bill","Kitchen","Bill"]);
        categories.Remove(ids[1]);
        var old = Build("KOT",lines[..3]);
        Expect(old,["Bill","Default","Bill"]);
        categories[ids[1]] = "Bill";
        Expect(Build("KOT",lines[..3],old),["Bill","Bill","Bill"]);
        if (old.Cast<object>().All(d => (bool)matches.Invoke(null,[Routes(),d,lines])!))
            throw new Exception("Allowed stale default printer plan");
        Expect(Build("KOT",[JsonSerializer.SerializeToElement(new { name="missing" })]),[]);
        Expect(Build("BILL",lines[..2]),["Bill","Bill"]);
        CheckPersistence(worker, Routes(), json);
        Console.WriteLine("Windows KOT routing, reprints, retry guard and bills passed.");
    }

    private static void CheckPersistence(Type worker, object routes, JsonSerializerOptions json)
    {
        // Exercise the real settings file without starting the print polling loop.
        var folder = Directory.CreateTempSubdirectory("pos-routing-");
        var file = Path.Combine(folder.FullName, "background-print.json");
        const string origin = "http://localhost:5173";
        const BindingFlags flags = BindingFlags.Instance | BindingFlags.NonPublic;
        object Load() => worker.GetConstructors(flags).Single().Invoke(
            [new PrintService(), (Func<string>)(() => "NORMAL"), folder.FullName]);
        JsonElement Status(object instance) =>
            JsonSerializer.SerializeToElement(worker.GetMethod("Status",flags)!.Invoke(instance,null),json);
        try
        {
            File.WriteAllText(file,JsonSerializer.Serialize(new {
                origin, pcId="test", branchId="one", credential="unused",
                routes=new {printers=Array.Empty<object>(),bills=Array.Empty<string>(),categories=new {}}
            }));
            var instance = Load();
            var old = Status(instance).GetProperty("revision").GetString();
            var configure = worker.GetMethod("Configure",flags)!;
            var input = JsonSerializer.Deserialize(JsonSerializer.Serialize(new {routes,expectedRevision=old},json),
                configure.GetParameters()[1].ParameterType,json);
            void Save() => ((Task)configure.Invoke(instance,[origin,input,CancellationToken.None])!).GetAwaiter().GetResult();
            Save();
            try { Save(); throw new Exception("Stale update accepted"); }
            catch (InvalidDataException ex) when (ex.Message.Contains("assignments changed")) {}
            var restored = Status(Load());
            if (restored.GetProperty("revision").GetString() == old ||
                restored.GetProperty("routes").GetProperty("categories").EnumerateObject().Count() != 39)
                throw new Exception("Lost assignments on agent restart");
        }
        finally { File.Delete(file); folder.Delete(); }
    }
}
