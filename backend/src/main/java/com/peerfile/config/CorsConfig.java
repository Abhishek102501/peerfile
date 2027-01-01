package com.peerfile.config;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.context.annotation.Configuration;
import org.springframework.web.servlet.config.annotation.*;
import java.util.Arrays;
/** CORS allow-list from env PEERFILE_ALLOWED_ORIGINS (comma-separated).
 * Default covers production frontend + local dev; never "*" in production. */
@Configuration public class CorsConfig implements WebMvcConfigurer {
 @Value("${peerfile.allowed-origins:https://peerfile.vercel.app,http://localhost:5173,http://127.0.0.1:5173}")
 String origins;
 public String[] originArray() { return Arrays.stream(origins.split(",")).map(String::trim).filter(s -> !s.isEmpty()).toArray(String[]::new); }
 @Override public void addCorsMappings(CorsRegistry r) {
  r.addMapping("/api/**").allowedOrigins(originArray()).allowedMethods("GET","POST","PUT","DELETE").maxAge(3600);
 }
}
