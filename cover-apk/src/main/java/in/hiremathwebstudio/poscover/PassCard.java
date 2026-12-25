package in.hiremathwebstudio.poscover;

import android.app.Activity;
import android.content.Intent;
import android.graphics.*;
import android.widget.Toast;
import androidx.core.content.FileProvider;
import com.google.zxing.BarcodeFormat;
import com.google.zxing.qrcode.QRCodeWriter;
import java.io.*;
import java.util.concurrent.Executor;

final class PassCard {
    private final Activity host;
    private byte[] pending;
    PassCard(Activity host){this.host=host;}

    private static byte[] card(String code) throws Exception {
        if(!code.matches("CP-[A-F0-9]{16}")) throw new IllegalArgumentException();
        var matrix=new QRCodeWriter().encode(code,BarcodeFormat.QR_CODE,600,600);
        Bitmap bitmap=Bitmap.createBitmap(600,680,Bitmap.Config.ARGB_8888);
        Canvas canvas=new Canvas(bitmap);
        canvas.drawColor(Color.WHITE);
        int[] pixels=new int[600*600];
        for(int y=0;y<600;y++)for(int x=0;x<600;x++)pixels[y*600+x]=matrix.get(x,y)?Color.BLACK:Color.WHITE;
        bitmap.setPixels(pixels,0,600,0,0,600,600);
        Paint paint=new Paint(Paint.ANTI_ALIAS_FLAG);
        paint.setTextAlign(Paint.Align.CENTER);
        paint.setTextSize(36);
        paint.setTypeface(Typeface.MONOSPACE);
        canvas.drawText(code,300,628,paint);
        var bytes=new ByteArrayOutputStream();
        bitmap.compress(Bitmap.CompressFormat.PNG,100,bytes);
        bitmap.recycle();
        return bytes.toByteArray();
    }
    String image(String code){
        try{return android.util.Base64.encodeToString(card(code),android.util.Base64.NO_WRAP);}
        catch(Exception ex){return "";}
    }
    private void notifyUser(String message){
        host.runOnUiThread(()->Toast.makeText(host,message,Toast.LENGTH_SHORT).show());
    }
    void save(int result,Intent data,Executor executor){
        byte[] png=pending;
        pending=null;
        if(result!=Activity.RESULT_OK || data==null || data.getData()==null)return;
        if(png==null){notifyUser("Open the pass and try saving again");return;}
        executor.execute(()->{
            try(OutputStream out=host.getContentResolver().openOutputStream(data.getData())){
                out.write(png);
            }catch(Exception ex){notifyUser("Unable to save pass");return;}
            notifyUser("Pass saved");
        });
    }
    void export(String code,boolean share){
        try{
            byte[] png=card(code);
            if(!share){
                host.runOnUiThread(()->{
                    pending=png;
                    try{host.startActivityForResult(new Intent(Intent.ACTION_CREATE_DOCUMENT)
                        .addCategory(Intent.CATEGORY_OPENABLE).setType("image/png")
                        .putExtra(Intent.EXTRA_TITLE,"Cover-"+code.substring(code.length()-6)+".png"),42);}
                    catch(Exception ex){pending=null;notifyUser("File picker unavailable");}
                });
                return;
            }
            var dir=new File(host.getCacheDir(),"passes");
            dir.mkdirs();
            var old=dir.listFiles();
            if(old!=null)for(var cached:old)if(cached.lastModified()<System.currentTimeMillis()-600000)cached.delete();
            var file=File.createTempFile("pass-",".png",dir);
            try(var out=new FileOutputStream(file)){out.write(png);}
            var uri=FileProvider.getUriForFile(host,host.getPackageName()+".files",file);
            var send=new Intent(Intent.ACTION_SEND).setType("image/png")
                .putExtra(Intent.EXTRA_STREAM,uri).addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
            host.runOnUiThread(()->{
                try{host.startActivity(Intent.createChooser(send,"Share cover pass"));}
                catch(Exception ex){notifyUser("Sharing unavailable");}
                new android.os.Handler(android.os.Looper.getMainLooper()).postDelayed(()->file.delete(),600000);
            });
        }catch(Exception ex){notifyUser("Unable to export pass");}
    }
}
