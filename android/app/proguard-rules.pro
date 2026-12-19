# Add project specific ProGuard rules here.

# Keep data classes for Gson serialization
-keepclassmembers class com.kreativekoala.summaryai.data.api.models.** { *; }
-keepclassmembers class com.kreativekoala.summaryai.domain.model.** { *; }

# Retrofit
-keepattributes Signature
-keepattributes Exceptions
-keepattributes *Annotation*
-keepclassmembers,allowshrinking,allowobfuscation interface * {
    @retrofit2.http.* <methods>;
}
-dontwarn org.codehaus.mojo.animal_sniffer.IgnoreJRERequirement
-dontwarn javax.annotation.**
-dontwarn kotlin.Unit
-dontwarn retrofit2.KotlinExtensions
-dontwarn retrofit2.KotlinExtensions$*

# OkHttp
-dontwarn okhttp3.**
-dontwarn okio.**

# Gson
-keepattributes Signature
-keepattributes *Annotation*
-dontwarn sun.misc.**
-keep class com.google.gson.stream.** { *; }

# Supabase / Ktor
-keep class io.ktor.** { *; }
-keep class io.github.jan.supabase.** { *; }
-dontwarn java.lang.management.ManagementFactory
-dontwarn java.lang.management.RuntimeMXBean
-dontwarn org.slf4j.impl.StaticLoggerBinder

# Coroutines
-keepnames class kotlinx.coroutines.internal.MainDispatcherFactory {}
-keepnames class kotlinx.coroutines.CoroutineExceptionHandler {}
-keepclassmembers class kotlinx.coroutines.** {
    volatile <fields>;
}

# Google Play Billing
-keep class com.android.vending.billing.**

# Keep generic signature of Call, Response (R8 full mode strips signatures from non-kept items)
-keep,allowobfuscation,allowshrinking interface retrofit2.Call
-keep,allowobfuscation,allowshrinking class retrofit2.Response
-keep,allowobfuscation,allowshrinking class kotlin.coroutines.Continuation

# TikTok SDK
-dontwarn com.android.installreferrer.api.InstallReferrerClient$Builder
-dontwarn com.android.installreferrer.api.InstallReferrerClient
-dontwarn com.android.installreferrer.api.InstallReferrerStateListener

# ---- R8 (minify + obfuscation) rules, added 2026-12 ----
# Keep line numbers so Play can deobfuscate stack traces with mapping.txt.
-keepattributes SourceFile,LineNumberTable
-renamesourcefileattribute SourceFile
-keepattributes InnerClasses,EnclosingMethod

# Gson models: Gson reads and writes field names by reflection and several
# models have fields without @SerializedName. Keep every Retrofit/Gson model
# whole (class, fields, constructors), not just its members.
-keep class com.kreativekoala.summaryai.data.api.models.** { *; }
-keep class com.kreativekoala.summaryai.data.api.coaching.** { *; }
-keep class com.kreativekoala.summaryai.domain.model.** { *; }
-keep class com.kreativekoala.summaryai.data.api.PushTokenRequest { *; }
-keep class com.kreativekoala.summaryai.data.api.BotAllowance { *; }
-keep class com.kreativekoala.summaryai.data.api.BotPlanPurchaseRequest { *; }
-keep class com.kreativekoala.summaryai.data.api.BotEventRequest { *; }
-keep class com.kreativekoala.summaryai.data.api.WinbackEligibility { *; }
-keep class com.kreativekoala.summaryai.data.api.WinbackEventRequest { *; }
-keep class com.kreativekoala.summaryai.data.repository.EndedFrame { *; }

# Twilio Voice SDK: JNI calls back into these classes by name.
-keep class com.twilio.** { *; }
-keep class tvo.webrtc.** { *; }
-dontwarn tvo.webrtc.**

# TikTok Business SDK reflects on its own classes and on Play Billing.
-keep class com.tiktok.** { *; }
-dontwarn com.tiktok.**
