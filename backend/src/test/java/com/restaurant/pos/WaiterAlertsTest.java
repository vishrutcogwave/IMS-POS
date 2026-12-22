package com.restaurant.pos;

import com.fasterxml.jackson.databind.ObjectMapper;
import com.google.auth.oauth2.AccessToken;
import com.google.auth.oauth2.GoogleCredentials;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;
import org.mockito.ArgumentCaptor;
import org.springframework.test.util.ReflectionTestUtils;

import java.net.http.*;
import java.nio.file.*;
import java.security.KeyPairGenerator;
import java.util.*;
import java.util.function.Supplier;
import java.util.concurrent.*;

import static org.junit.jupiter.api.Assertions.*;
import static org.mockito.ArgumentMatchers.*;
import static org.mockito.Mockito.*;

class WaiterAlertsTest {
    private final ObjectMapper mapper = new ObjectMapper();
    private final TenantJdbc db = mock(TenantJdbc.class);

    @Test void noFirebaseKeepsLocalMonitoringAvailable() {
        var server = new WaiterAlerts(db,mapper,"","");
        try {
            server.wake(UUID.randomUUID(),UUID.randomUUID());
            verifyNoInteractions(db);
        } finally { server.shutdown(); }
    }

    @Test @SuppressWarnings("unchecked")
    void publicConfigurationAndWakeSignalAreRestricted(@TempDir Path folder) throws Exception {
        String pem = Base64.getMimeEncoder().encodeToString(KeyPairGenerator.getInstance("RSA").generateKeyPair().getPrivate().getEncoded());
        Path client = folder.resolve("android.json"), key = folder.resolve("account.json");
        Files.writeString(client, """
                {"project_info":{"project_id":"test-project","project_number":"12345"},
                 "client":[{"client_info":{"mobilesdk_app_id":"1:12345:android:abcd",
                     "android_client_info":{"package_name":"in.hiremathwebstudio.poswaiter"}},
                     "api_key":[{"current_key":"public-app-key"}]}]}
                """);
        mapper.writeValue(key.toFile(), Map.of("type","service_account","project_id","test-project","client_id","123",
                "client_email","test@example.test","private_key_id","test",
                "private_key","-----BEGIN PRIVATE KEY-----\n"+pem+"\n-----END PRIVATE KEY-----\n"));
        var server=new WaiterAlerts(db,mapper,client.toString(),key.toString());
        try {
            assertEquals(Map.of("appId","1:12345:android:abcd","project","test-project","sender","12345","apiKey","public-app-key"),
                    ReflectionTestUtils.getField(server,"config"));
            HttpClient http=mock(HttpClient.class);
            ReflectionTestUtils.setField(server,"client",http);
            ReflectionTestUtils.setField(server,"credentials",GoogleCredentials.create(new AccessToken("local",new Date(System.currentTimeMillis()+3600000))));
            UUID tenant=UUID.randomUUID(), outlet=UUID.randomUUID(), user=UUID.randomUUID();
            when(db.asTenant(eq(tenant),any())).thenAnswer(i->i.<Supplier<?>>getArgument(1).get());
            var staff=Map.<String,Object>of("role","WAITER","user_id",user,"waiter_fcm_token","device");
            var revoked=Map.<String,Object>of("role","WAITER","user_id",user,"waiter_fcm_token","other","permitted_actions",List.of("ORDER"));
            when(db.list(contains("from auth_sessions"),eq(tenant),eq(outlet))).thenReturn(List.of(staff,staff,revoked));
            HttpResponse<String> response=mock(HttpResponse.class);
            when(response.statusCode()).thenReturn(404);
            when(response.body()).thenReturn("{\"errorCode\":\"UNREGISTERED\"}");
            when(http.send(any(),any(HttpResponse.BodyHandler.class))).thenReturn(response);
            server.wake(tenant,outlet);
            verify(db,timeout(4000)).update(contains("waiter_fcm_token=null"),eq(tenant),eq(outlet),eq("device"));
            server.shutdown();
            assertTrue(((ExecutorService)ReflectionTestUtils.getField(server,"workers")).awaitTermination(2,TimeUnit.SECONDS));
            var sent=ArgumentCaptor.forClass(HttpRequest.class);
            verify(http,times(1)).send(sent.capture(),any(HttpResponse.BodyHandler.class));
            HttpRequest request=sent.getValue();
            assertEquals("https://fcm.googleapis.com/v1/projects/test-project/messages:send",request.uri().toString());
            assertEquals("Bearer local",request.headers().firstValue("Authorization").orElseThrow());
            var body=HttpResponse.BodySubscribers.ofByteArray();
            request.bodyPublisher().orElseThrow().subscribe(new java.util.concurrent.Flow.Subscriber<>() {
                public void onSubscribe(java.util.concurrent.Flow.Subscription s) {body.onSubscribe(s);}
                public void onNext(java.nio.ByteBuffer b) {body.onNext(List.of(b));}
                public void onComplete() {body.onComplete();}
                public void onError(Throwable t) {body.onError(t);}
            });
            var message=mapper.readTree(body.getBody().toCompletableFuture().get()).path("message");
            assertEquals("device",message.path("token").asText());
            assertEquals("HIGH",message.at("/android/priority").asText());
            assertEquals(mapper.valueToTree(Map.of("outlet",outlet.toString())),message.path("data"));
        } finally { server.shutdown(); }
    }
}
