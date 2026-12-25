package com.kreativekoala.summaryai.di

import javax.inject.Qualifier

/** The upload client plus the API's auth header, for audio sent through the backend's upload relay. */
@Qualifier
@Retention(AnnotationRetention.BINARY)
annotation class RelayUploadClient
