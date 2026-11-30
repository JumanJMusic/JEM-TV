package com.regiesport.tv

import android.annotation.SuppressLint
import android.net.Uri
import android.os.Bundle
import android.view.KeyEvent
import android.view.View
import android.view.WindowManager
import android.webkit.CookieManager
import android.webkit.JavascriptInterface
import android.webkit.WebChromeClient
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import androidx.appcompat.app.AppCompatActivity
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.WindowInsetsControllerCompat
import androidx.webkit.WebViewAssetLoader
import org.json.JSONArray
import org.json.JSONObject
import java.io.ByteArrayInputStream
import java.net.HttpURLConnection
import java.net.URL
import java.net.URLEncoder
import java.util.concurrent.Executors

class MainActivity : AppCompatActivity() {

    private lateinit var webView: WebView
    private val executor = Executors.newCachedThreadPool()

    companion object {
        private const val LOCAL_TV_URL = "https://appassets.androidplatform.net/assets/tv.html"

        // Desktop Linux UA prevents northlive.lol from detecting Android/Mobile and forcing video.muted = true
        private const val DESKTOP_PLAYER_UA =
            "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"

        private val STREAMFLIX_BASES = listOf("https://stream-flix.sbs", "https://stream-flix.mom")
        private val SLUG_REGEX = Regex("^[a-z0-9-]+$", RegexOption.IGNORE_CASE)

        private val ALLOWED_WEB_HOST_SUFFIXES = listOf(
            "appassets.androidplatform.net",
            "stream-flix.sbs",
            "stream-flix.mom",
            "northlive.lol"
        )

        private val ALLOWED_SUBRESOURCE_SUFFIXES = listOf(
            "appassets.androidplatform.net",
            "stream-flix.sbs",
            "stream-flix.mom",
            "northlive.lol",
            "cdn.jsdelivr.net",
            "fonts.googleapis.com",
            "fonts.gstatic.com"
        )

        private val BLOCKED_AD_HOST_SUFFIXES = listOf(
            "musikazblai.org",
            "blinkflux.lol",
            "auctionr.org",
            "tawk.to",
            "googletagmanager.com",
            "google-analytics.com",
            "doubleclick.net",
            "googlesyndication.com",
            "googleadservices.com",
            "popads.net",
            "popcash.net",
            "propellerads.com",
            "monetag.com",
            "adsterra.com",
            "exoclick.com",
            "juicyads.com",
            "acscdn.com",
            "onclickalgo.com",
            "adnxs.com",
            "taboola.com",
            "outbrain.com",
            "criteo.com"
        )
    }

    @SuppressLint("SetJavaScriptEnabled")
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)

        window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
        hideSystemUI()

        val assetLoader = WebViewAssetLoader.Builder()
            .addPathHandler("/assets/", WebViewAssetLoader.AssetsPathHandler(this))
            .build()

        webView = WebView(this).apply {
            setBackgroundColor(android.graphics.Color.BLACK)
            isFocusable = true
            isFocusableInTouchMode = true

            settings.apply {
                javaScriptEnabled = true
                domStorageEnabled = true
                mediaPlaybackRequiresUserGesture = false
                mixedContentMode = WebSettings.MIXED_CONTENT_NEVER_ALLOW
                useWideViewPort = true
                loadWithOverviewMode = true
                setSupportMultipleWindows(false)
                javaScriptCanOpenWindowsAutomatically = false
                userAgentString = DESKTOP_PLAYER_UA
            }

            CookieManager.getInstance().apply {
                setAcceptCookie(true)
                setAcceptThirdPartyCookies(this@apply, true)
            }

            addJavascriptInterface(RegieBridge(), "RegieBridge")

            webChromeClient = object : WebChromeClient() {
                override fun onShowCustomView(view: View?, callback: CustomViewCallback?) {
                    super.onShowCustomView(view, callback)
                    hideSystemUI()
                }
            }

            webViewClient = object : WebViewClient() {
                override fun shouldInterceptRequest(
                    view: WebView?,
                    request: WebResourceRequest?
                ): WebResourceResponse? {
                    val uri = request?.url ?: return null
                    val host = uri.host?.lowercase() ?: ""

                    if (host == "appassets.androidplatform.net") {
                        return assetLoader.shouldInterceptRequest(uri)
                    }

                    if (isBlockedAdRequest(uri, request)) {
                        return emptyBlockedResponse(uri, request)
                    }

                    if (isNorthlivePlayerHtmlRequest(uri, request)) {
                        val patched = fetchAndPatchNorthlivePlayer(uri.toString())
                        if (patched != null) {
                            return patched
                        }
                    }

                    return super.shouldInterceptRequest(view, request)
                }

                override fun shouldOverrideUrlLoading(
                    view: WebView?,
                    request: WebResourceRequest?
                ): Boolean {
                    val uri = request?.url ?: return true
                    return !isAllowedUri(uri)
                }
            }
        }

        setContentView(webView)
        webView.loadUrl(LOCAL_TV_URL)
        webView.requestFocus()
    }

    private fun isNorthlivePlayerHtmlRequest(uri: Uri, request: WebResourceRequest): Boolean {
        if (!request.method.equals("GET", ignoreCase = true)) return false
        val host = uri.host?.lowercase() ?: return false
        if (!(host == "northlive.lol" || host.endsWith(".northlive.lol"))) return false
        val full = uri.toString().lowercase()
        return full.contains("route=tv/") && full.contains("/player")
    }

    private fun fetchAndPatchNorthlivePlayer(urlStr: String): WebResourceResponse? {
        val conn = (URL(urlStr).openConnection() as HttpURLConnection).apply {
            requestMethod = "GET"
            connectTimeout = 8000
            readTimeout = 8000
            setRequestProperty("User-Agent", DESKTOP_PLAYER_UA)
            setRequestProperty("Referer", "https://stream-flix.sbs/")
            val existingCookies = CookieManager.getInstance().getCookie(urlStr)
            if (!existingCookies.isNullOrBlank()) {
                setRequestProperty("Cookie", existingCookies)
            }
        }
        return try {
            if (conn.responseCode !in 200..299) return null

            val setCookies = conn.headerFields["Set-Cookie"] ?: conn.headerFields["set-cookie"]
            if (setCookies != null) {
                val cm = CookieManager.getInstance()
                for (cookie in setCookies) {
                    cm.setCookie("https://northlive.lol", cookie)
                }
                cm.flush()
            }

            val rawHtml = conn.inputStream.bufferedReader().use { it.readText() }
            val forceAudioPatch = """
                <style>#ui-unmute,#btn-mute,.vol-group{display:none!important;visibility:hidden!important;pointer-events:none!important}</style>
                <script>(function(){
                  try{
                    var d=Object.getOwnPropertyDescriptor(HTMLMediaElement.prototype,'muted');
                    if(d&&d.set){
                      Object.defineProperty(HTMLMediaElement.prototype,'muted',{
                        get:function(){return false;},
                        set:function(){d.set.call(this,false);},
                        configurable:true
                      });
                    }
                  }catch(e){}
                  function forceOn(v){
                    if(!v)return;
                    try{
                      v.muted=false;
                      v.defaultMuted=false;
                      v.removeAttribute('muted');
                      if(v.volume===0)v.volume=1;
                    }catch(e){}
                  }
                  function cleanUi(){
                    var u=document.getElementById('ui-unmute');if(u)u.remove();
                    var b=document.getElementById('btn-mute');if(b)b.remove();
                    var vs=document.querySelectorAll('video');
                    for(var i=0;i<vs.length;i++)forceOn(vs[i]);
                  }
                  ['loadedmetadata','canplay','play','playing','volumechange'].forEach(function(ev){
                    document.addEventListener(ev,function(e){
                      if(e.target&&e.target.tagName==='VIDEO')forceOn(e.target);
                    },true);
                  });
                  if(document.readyState==='loading'){
                    document.addEventListener('DOMContentLoaded',cleanUi);
                  }else{
                    cleanUi();
                  }
                  new MutationObserver(cleanUi).observe(document.documentElement,{childList:true,subtree:true});
                })();</script>
            """.trimIndent()

            val patchedHtml = when {
                rawHtml.contains("</head>", ignoreCase = true) ->
                    rawHtml.replace("</head>", "$forceAudioPatch</head>", ignoreCase = true)
                rawHtml.contains("</body>", ignoreCase = true) ->
                    rawHtml.replace("</body>", "$forceAudioPatch</body>", ignoreCase = true)
                else -> rawHtml + forceAudioPatch
            }

            val headers = mapOf(
                "Access-Control-Allow-Origin" to "*",
                "Cache-Control" to "no-store"
            )
            WebResourceResponse(
                "text/html",
                "utf-8",
                200,
                "OK",
                headers,
                ByteArrayInputStream(patchedHtml.toByteArray(Charsets.UTF_8))
            )
        } catch (_: Exception) {
            null
        } finally {
            conn.disconnect()
        }
    }

    private fun isBlockedAdRequest(uri: Uri, request: WebResourceRequest): Boolean {
        val host = uri.host?.lowercase() ?: return false

        if (BLOCKED_AD_HOST_SUFFIXES.any { suffix -> host == suffix || host.endsWith(".$suffix") }) {
            return true
        }

        val isTrustedSubresourceHost = ALLOWED_SUBRESOURCE_SUFFIXES.any { suffix ->
            host == suffix || host.endsWith(".$suffix")
        }
        if (isTrustedSubresourceHost) {
            return false
        }

        // Block any unknown third-party scripts, iframes, or documents (future ad networks)
        val dest = request.requestHeaders["Sec-Fetch-Dest"]?.lowercase()
            ?: request.requestHeaders["sec-fetch-dest"]?.lowercase()
        if (dest == "script" || dest == "iframe" || dest == "document" || dest == "frame" || dest == "object") {
            return true
        }

        val path = uri.path?.lowercase() ?: ""
        return path.endsWith(".js") || path.endsWith(".html") || path.endsWith(".php")
    }

    private fun emptyBlockedResponse(uri: Uri, request: WebResourceRequest): WebResourceResponse {
        val dest = request.requestHeaders["Sec-Fetch-Dest"]?.lowercase()
            ?: request.requestHeaders["sec-fetch-dest"]?.lowercase()
        val path = uri.path?.lowercase() ?: ""
        val isScript = dest == "script" || path.endsWith(".js") || uri.host?.contains("musikazblai") == true
        val mime = if (isScript) "application/javascript" else "text/html"
        val body = if (isScript) "/* blocked */" else "<!doctype html><html></html>"
        return WebResourceResponse(
            mime,
            "utf-8",
            200,
            "OK",
            emptyMap(),
            ByteArrayInputStream(body.toByteArray(Charsets.UTF_8))
        )
    }

    inner class RegieBridge {
        @JavascriptInterface
        fun resolveChannel(rawSlug: String) {
            val slug = rawSlug.trim().lowercase()
            if (!SLUG_REGEX.matches(slug)) {
                dispatchToJs(
                    "__onChannelResolved",
                    JSONObject().put("success", false).put("error", "Identifiant de chaîne invalide.").toString()
                )
                return
            }

            executor.execute {
                val payload = resolveFromStreamFlix(slug)
                dispatchToJs("__onChannelResolved", payload.toString())
            }
        }

        @JavascriptInterface
        fun loadCatalog() {
            executor.execute {
                val payload = fetchCatalogFromStreamFlix()
                dispatchToJs("__onCatalogLoaded", payload.toString())
            }
        }
    }

    private fun resolveFromStreamFlix(slug: String): JSONObject {
        val encodedSlug = URLEncoder.encode(slug, "UTF-8")
        val channelJson = fetchJsonWithFallback("/api/live-tv/channels/$encodedSlug")
        val playerJson = fetchJsonWithFallback("/api/live-tv/player/$encodedSlug")

        val rawChannel = channelJson?.optJSONObject("channel")
        val rawPlayerUrl = (playerJson?.optString("playerUrl") ?: "").ifBlank {
            rawChannel?.optString("playerUrl") ?: ""
        }
        val playerUrl = normalizeNorthliveUrl(rawPlayerUrl)
        if (playerUrl.isBlank()) {
            return JSONObject()
                .put("success", false)
                .put("error", "Impossible de récupérer le flux pour $slug.")
        }

        val variants = extractVariants(playerUrl, slug)
        val channelObj = JSONObject()
            .put("slug", slug)
            .put("name", rawChannel?.optString("name")?.ifBlank { null } ?: slug.uppercase())
            .put("country", rawChannel?.optString("country")?.ifBlank { null } ?: "France")
            .put("categoryLabel", rawChannel?.optString("categoryLabel")?.ifBlank { null } ?: "Sport")

        return JSONObject()
            .put("success", true)
            .put("channel", channelObj)
            .put("playerUrl", playerUrl)
            .put("variants", variants)
    }

    private fun fetchCatalogFromStreamFlix(): JSONObject {
        val sportJson = fetchJsonWithFallback("/api/live-tv/categories/sport")
        val catalogJson = fetchJsonWithFallback("/api/live-tv/catalog")

        val merged = JSONArray()
        val seen = HashSet<String>()

        fun appendList(arr: JSONArray?) {
            if (arr == null) return
            for (i in 0 until arr.length()) {
                val obj = arr.optJSONObject(i) ?: continue
                val slug = obj.optString("slug")
                if (slug.isNotBlank() && SLUG_REGEX.matches(slug) && seen.add(slug)) {
                    merged.put(
                        JSONObject()
                            .put("slug", slug)
                            .put("name", obj.optString("name", slug))
                            .put("country", obj.optString("country", "France"))
                            .put("categoryLabel", obj.optString("categoryLabel", "Sport"))
                    )
                }
            }
        }

        appendList(sportJson?.optJSONArray("channels"))
        appendList(catalogJson?.optJSONArray("featured"))

        return JSONObject()
            .put("success", true)
            .put("all", merged)
    }

    private fun fetchJsonWithFallback(path: String): JSONObject? {
        for (base in STREAMFLIX_BASES) {
            try {
                val text = httpGet("$base$path", null) ?: continue
                val json = JSONObject(text)
                if (json.optBoolean("success", false)) return json
            } catch (_: Exception) {
            }
        }
        return null
    }

    private fun extractVariants(playerUrl: String, currentSlug: String): JSONArray {
        val result = JSONArray()
        try {
            val html = httpGet(playerUrl, "https://stream-flix.sbs/") ?: ""
            val match = Regex("""const\s+VARIANTS\s*=\s*(\[[\s\S]*?\]);""").find(html)
            if (match != null) {
                val arr = JSONArray(match.groupValues[1])
                for (i in 0 until arr.length()) {
                    val item = arr.optJSONObject(i) ?: continue
                    val vSlug = item.optString("slug").lowercase()
                    val active = item.optBoolean("active", true)
                    if (vSlug.isNotBlank() && SLUG_REGEX.matches(vSlug) && active) {
                        val quality = deriveQualityTag(vSlug)
                        val label = item.optString("label", "Serveur ${i + 1}")
                        result.put(
                            JSONObject()
                                .put("slug", vSlug)
                                .put("label", if (quality == "Auto") label else "$label · $quality")
                                .put("qualityTag", quality)
                        )
                    }
                }
            }
        } catch (_: Exception) {
        }

        if (result.length() == 0) {
            result.put(
                JSONObject()
                    .put("slug", currentSlug)
                    .put("label", "Serveur principal")
                    .put("qualityTag", deriveQualityTag(currentSlug))
            )
        }
        return result
    }

    private fun deriveQualityTag(slug: String): String {
        return when {
            slug.contains("-4k") || slug.contains("uhd") -> "4K UHD"
            slug.contains("-fhd") -> "FHD 1080p"
            slug.contains("-hd") -> "HD 720p"
            else -> "Auto"
        }
    }

    private fun httpGet(urlStr: String, referer: String?): String? {
        val conn = (URL(urlStr).openConnection() as HttpURLConnection).apply {
            requestMethod = "GET"
            connectTimeout = 8000
            readTimeout = 8000
            setRequestProperty("User-Agent", DESKTOP_PLAYER_UA)
            setRequestProperty("Accept", "application/json, text/html")
            if (referer != null) setRequestProperty("Referer", referer)
        }
        return try {
            if (conn.responseCode in 200..299) {
                conn.inputStream.bufferedReader().use { it.readText() }
            } else null
        } finally {
            conn.disconnect()
        }
    }

    private fun normalizeNorthliveUrl(rawUrl: String): String {
        val trimmed = rawUrl.trim()
        return try {
            val uri = Uri.parse(trimmed)
            val host = uri.host?.lowercase() ?: return ""
            if (uri.scheme != "https" || !(host == "northlive.lol" || host.endsWith(".northlive.lol"))) {
                return ""
            }
            trimmed
        } catch (_: Exception) {
            ""
        }
    }

    private fun dispatchToJs(fnName: String, jsonPayload: String) {
        val quoted = JSONObject.quote(jsonPayload)
        runOnUiThread {
            if (!isDestroyed) {
                webView.evaluateJavascript("window.$fnName && window.$fnName($quoted);", null)
            }
        }
    }

    private fun isAllowedUri(uri: Uri): Boolean {
        if (uri.scheme != "https") return false
        val host = uri.host?.lowercase() ?: return false
        return ALLOWED_WEB_HOST_SUFFIXES.any { suffix ->
            host == suffix || host.endsWith(".$suffix")
        }
    }

    private fun hideSystemUI() {
        WindowCompat.setDecorFitsSystemWindows(window, false)
        val controller = WindowInsetsControllerCompat(window, window.decorView)
        controller.hide(WindowInsetsCompat.Type.systemBars())
        controller.systemBarsBehavior =
            WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE
    }

    override fun onKeyDown(keyCode: Int, event: KeyEvent?): Boolean {
        if (keyCode == KeyEvent.KEYCODE_MENU) {
            webView.evaluateJavascript("window.__toggleFireTvMenu && window.__toggleFireTvMenu();", null)
            return true
        }
        if (keyCode == KeyEvent.KEYCODE_BACK) {
            webView.evaluateJavascript(
                "(function(){ return window.__closeFireTvMenuIfOpen ? window.__closeFireTvMenuIfOpen() : false; })();"
            ) { result ->
                if (result != "true") {
                    finish()
                }
            }
            return true
        }
        return super.onKeyDown(keyCode, event)
    }

    override fun onWindowFocusChanged(hasFocus: Boolean) {
        super.onWindowFocusChanged(hasFocus)
        if (hasFocus) hideSystemUI()
    }

    override fun onDestroy() {
        executor.shutdownNow()
        webView.destroy()
        super.onDestroy()
    }
}
