package com.peerfile.config;
import com.fasterxml.jackson.databind.*; import org.springframework.stereotype.Component;
import org.springframework.web.socket.*; import org.springframework.web.socket.handler.TextWebSocketHandler;
import java.util.*; import java.util.concurrent.*;
/** Relays WebRTC offer/answer/ICE between peers in a room. File bytes never pass through here. */
@Component public class SignalingHandler extends TextWebSocketHandler {
 private final ObjectMapper mapper=new ObjectMapper();
 private final Map<String,WebSocketSession> sessions=new ConcurrentHashMap<>(); // room:peer -> session
 public void afterConnectionEstablished(WebSocketSession s) throws Exception { s.sendMessage(new TextMessage("{\"type\":\"connected\"}")); }
 protected void handleTextMessage(WebSocketSession s,TextMessage msg) throws Exception {
  JsonNode n=mapper.readTree(msg.getPayload()); String type=n.path("type").asText();
  String room=n.path("roomId").asText(), from=n.path("from").asText(), to=n.path("to").asText();
  if(type.equals("register")){ sessions.put(room+":"+from,s); s.getAttributes().put("key",room+":"+from); return; }
  WebSocketSession target=sessions.get(room+":"+to);
  if(target!=null && target.isOpen()) target.sendMessage(new TextMessage(msg.getPayload()));
 }
 public void afterConnectionClosed(WebSocketSession s,CloseStatus c){ Object k=s.getAttributes().get("key"); if(k!=null) sessions.remove(k.toString()); }
}
