package com.peerfile.config;
import org.springframework.context.annotation.Configuration;
import org.springframework.web.socket.config.annotation.*;
@Configuration @EnableWebSocket public class WebSocketConfig implements WebSocketConfigurer {
 private final SignalingHandler handler; public WebSocketConfig(SignalingHandler h){handler=h;}
 public void registerWebSocketHandlers(WebSocketHandlerRegistry r){r.addHandler(handler,"/ws/signaling").setAllowedOrigins("*");}
}
