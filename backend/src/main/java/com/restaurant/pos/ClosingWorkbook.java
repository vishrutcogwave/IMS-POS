package com.restaurant.pos;

import java.io.*;
import java.nio.charset.StandardCharsets;
import java.util.*;
import java.util.zip.*;

/** Small, write-only Excel workbooks. All user strings are literal inline cells. */
final class ClosingWorkbook {
    private static final String MAIN="http://schemas.openxmlformats.org/spreadsheetml/2006/main";
    private static final String REL="http://schemas.openxmlformats.org/officeDocument/2006/relationships";
    private static final String PACKAGE="http://schemas.openxmlformats.org/package/2006/relationships";
    private static final String TYPE="application/vnd.openxmlformats-officedocument.spreadsheetml.";
    private static final String XML="<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\"?>";

    static byte[] excel(Map<String,List<List<Object>>> sheets) throws IOException {
        var bytes=new ByteArrayOutputStream();
        try(var zip=new ZipOutputStream(bytes)){
            StringBuilder types=new StringBuilder("<Types xmlns=\"http://schemas.openxmlformats.org/package/2006/content-types\"><Default Extension=\"rels\" ContentType=\"application/vnd.openxmlformats-package.relationships+xml\"/><Default Extension=\"xml\" ContentType=\"application/xml\"/>");
            types.append(part("/xl/workbook.xml","sheet.main")).append(part("/xl/styles.xml","styles"));
            StringBuilder book=new StringBuilder("<workbook xmlns=\""+MAIN+"\" xmlns:r=\""+REL+"\"><sheets>");
            StringBuilder links=new StringBuilder("<Relationships xmlns=\""+PACKAGE+"\">");
            entry(zip,"_rels/.rels","<Relationships xmlns=\""+PACKAGE+"\">"+link(1,"officeDocument","xl/workbook.xml")+"</Relationships>");
            int n=0;
            for(var sheet:sheets.entrySet()){
                n++;
                String path="worksheets/sheet"+n+".xml";
                types.append(part("/xl/"+path,"worksheet"));
                book.append("<sheet name=\""+escape(sheet.getKey())+"\" sheetId=\""+n+"\" r:id=\"rId"+n+"\"/>");
                links.append(link(n,"worksheet",path));
                entry(zip,"xl/"+path,worksheet(sheet.getValue()));
            }
            links.append(link(n+1,"styles","styles.xml"));
            entry(zip,"[Content_Types].xml",types+"</Types>");
            entry(zip,"xl/workbook.xml",book+"</sheets></workbook>");
            entry(zip,"xl/_rels/workbook.xml.rels",links+"</Relationships>");
            entry(zip,"xl/styles.xml","<styleSheet xmlns=\""+MAIN+"\">"+"""
                <fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><color rgb="FFFFFFFF"/><sz val="11"/><name val="Calibri"/></font></fonts>
                <fills count="3"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill><fill><patternFill patternType="solid"><fgColor rgb="FF71351F"/><bgColor indexed="64"/></patternFill></fill></fills>
                <borders count="1"><border/></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>
                <cellXfs count="3"><xf xfId="0" fontId="0" fillId="0" borderId="0" numFmtId="0"/><xf xfId="0" fontId="1" fillId="2" borderId="0" numFmtId="0" applyFill="1" applyFont="1"/><xf xfId="0" fontId="0" fillId="0" borderId="0" numFmtId="4" applyNumberFormat="1"/></cellXfs>
                <cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>
                """);
        }
        return bytes.toByteArray();
    }

    private static String worksheet(List<List<Object>> rows){
        StringBuilder xml=new StringBuilder("<worksheet xmlns=\""+MAIN+"\"><sheetViews><sheetView workbookViewId=\"0\"><pane ySplit=\"1\" topLeftCell=\"A2\" activePane=\"bottomLeft\" state=\"frozen\"/></sheetView></sheetViews><cols>");
        for(int i=0;i<rows.getFirst().size();i++){
            int width=16;
            for(var row:rows)width=Math.max(width,Math.min(60,String.valueOf(row.get(i)).length()+4));
            xml.append("<col min=\""+(i+1)+"\" max=\""+(i+1)+"\" width=\""+width+"\" customWidth=\"1\"/>");
        }
        xml.append("</cols><sheetData>");
        int n=0;
        for(var row:rows){
            xml.append("<row r=\"").append(++n).append("\">");
            int c=0;
            for(Object value:row){
                xml.append("<c r=\"").append((char)('A'+c++)).append(n);
                if(value instanceof Number)xml.append("\" s=\"").append(value.toString().contains(".")?2:0).append("\"><v>").append(value).append("</v></c>");
                else xml.append("\" s=\"").append(n==1?1:0).append("\" t=\"inlineStr\"><is><t>").append(escape(value.toString())).append("</t></is></c>");
            }
            xml.append("</row>");
        }
        return xml.append("</sheetData></worksheet>").toString();
    }
    private static String escape(String text){
        return text.replaceAll("[\\x00-\\x08\\x0B\\x0C\\x0E-\\x1F]","").replace("&","&amp;").replace("<","&lt;").replace(">","&gt;").replace("\"","&quot;");
    }
    private static String part(String path,String kind){
        return "<Override PartName=\""+path+"\" ContentType=\""+TYPE+kind+"+xml\"/>";
    }
    private static String link(int id,String kind,String target){
        return "<Relationship Id=\"rId"+id+"\" Type=\""+REL+"/"+kind+"\" Target=\""+target+"\"/>";
    }
    private static void entry(ZipOutputStream zip,String path,String content)throws IOException{
        zip.putNextEntry(new ZipEntry(path));
        zip.write((XML+content).getBytes(StandardCharsets.UTF_8));
        zip.closeEntry();
    }
}
