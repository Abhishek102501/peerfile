package com.peerfile.config;
import org.springframework.context.annotation.Configuration;
import org.springframework.web.socket.config.annotation.*;
@Configuration @EnableWebSocket public class WebSocketConfig implements WebSocketConfigurer {
 private final SignalingHandler handler; private final CorsConfig cors;
 public WebSocketConfig(SignalingHandler h, CorsConfig c) { handler = h; cors = c; }
 public void registerWebSocketHandlers(WebSocketHandlerRegistry r) {
  r.addHandler(handler, "/ws/signaling").setAllowedOrigins(cors.originArray());
 }
}
