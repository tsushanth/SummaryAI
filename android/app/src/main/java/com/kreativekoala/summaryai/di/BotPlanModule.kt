package com.kreativekoala.summaryai.di

import com.kreativekoala.summaryai.data.api.BotAllowanceApi
import com.kreativekoala.summaryai.data.repository.BotAllowanceRepository
import com.kreativekoala.summaryai.data.repository.BotAllowanceSource
import com.kreativekoala.summaryai.service.BotPlanPurchases
import com.kreativekoala.summaryai.service.PlayBotPlanPurchases
import com.kreativekoala.summaryai.ui.nextmeeting.NextMeetingSource
import com.kreativekoala.summaryai.ui.nextmeeting.ServerNextMeetingSource
import dagger.Binds
import dagger.Module
import dagger.Provides
import dagger.hilt.InstallIn
import dagger.hilt.components.SingletonComponent
import retrofit2.Retrofit
import javax.inject.Singleton

@Module
@InstallIn(SingletonComponent::class)
abstract class BotPlanModule {
    @Binds
    abstract fun bindBotAllowanceSource(impl: BotAllowanceRepository): BotAllowanceSource

    @Binds
    abstract fun bindBotPlanPurchases(impl: PlayBotPlanPurchases): BotPlanPurchases

    @Binds
    abstract fun bindNextMeetingSource(impl: ServerNextMeetingSource): NextMeetingSource

    companion object {
        @Provides
        @Singleton
        fun provideBotAllowanceApi(retrofit: Retrofit): BotAllowanceApi = retrofit.create(BotAllowanceApi::class.java)
    }
}
