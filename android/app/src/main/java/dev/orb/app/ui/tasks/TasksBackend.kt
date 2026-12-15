package dev.orb.app.ui.tasks

import dev.orb.app.AppContainer
import dev.orb.app.LinkRuntime
import dev.orb.app.link.api.ApiMethod
import dev.orb.app.link.api.ApiMethods
import dev.orb.app.link.net.ConnectionState
import dev.orb.app.link.net.LinkError
import dev.orb.app.link.net.LinkEvent
import dev.orb.app.link.net.LinkException
import dev.orb.app.ui.chats.SearchTask
import dev.orb.app.ui.chats.bool
import dev.orb.app.ui.chats.long
import dev.orb.app.ui.chats.str
import kotlinx.coroutines.async
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.SharedFlow
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.emitAll
import kotlinx.coroutines.flow.emptyFlow
import kotlinx.coroutines.flow.flow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put

/** The reasoning levels `tasks.reassign` and `tasks.create` accept. */
val TaskReasoning = listOf("low", "medium", "high")

/**
 * What the task screens need from the PC. Every action is a request to the PC; nothing runs on the phone.
 * An interface so the view models can be tested without a link.
 */
interface TasksBackend {
    val connection: StateFlow<ConnectionState>
    val events: SharedFlow<LinkEvent>

    /** Whether the linked PC can run [m]; what it cannot do is hidden, never shown disabled. */
    fun available(m: ApiMethod): Boolean

    /** The board as last saved on the phone; shown first and while the PC cannot be reached. */
    fun saved(): Flow<TasksData> = emptyFlow()

    /** Asks the PC for the board and saves the answer in the cache. */
    suspend fun list(): Result<TasksData>
    suspend fun search(q: String): Result<List<SearchTask>>

    /** `control.pause` / `control.resume`. */
    suspend fun setPaused(paused: Boolean): Result<Unit>
    suspend fun projects(): Result<List<String>>
    suspend fun create(project: String, title: String, description: String): Result<Unit>

    suspend fun get(id: Long): Result<TaskDetail>
    suspend fun diff(id: Long): Result<TaskDiff>
    suspend fun agents(): Result<List<AgentChoice>>

    /** → whether the queue stays paused for the others. */
    suspend fun launchAnyway(id: Long): Result<LaunchAnswer>
    suspend fun reassign(id: Long, agent: String, reasoning: String): Result<Unit>
    suspend fun followup(id: Long, text: String): Result<Unit>
    suspend fun retry(id: Long): Result<Unit>
    /** [checkpoint]: the run the person saw; the PC refuses a half-done join of a task that ran again since. */
    suspend fun undoJoin(id: Long, checkpoint: String? = null): Result<Unit>
    suspend fun retryJoin(id: Long, checkpoint: String? = null): Result<Unit>
    suspend fun cancel(id: Long): Result<Unit>
    suspend fun review(id: Long): Result<Unit>

    /** `projects.securityReview`: asks for a read-only security review of the project; the id of the task it creates, when the PC says it. */
    suspend fun securityReview(project: String): Result<Long?>

    /** `projects.branch`: the branch the project is on now; null when the folder is not a repository. */
    suspend fun branch(project: String): Result<String?>

    /** [checkpoint]: the run the person saw; the PC refuses to accept a task that ran again since. */
    suspend fun accept(id: Long, checkpoint: String? = null): Result<Unit>

    /** [checkpoint]: the point of return the person saw; the PC refuses to undo a task that has another one now. */
    suspend fun undo(id: Long, checkpoint: String? = null): Result<Unit>

    /** [hash] is the fingerprint the person saw: a task that changed meanwhile is refused instead of approved blind. */
    suspend fun decide(id: Long, approve: Boolean, hash: String): Result<Unit>
}

/** The parameters of `tasks.accept`: the guards go only to a PC that checks them (an older one would accept without them). */
object TaskParams {
    fun accept(id: Long, unheld: Boolean?, checkpoint: String?, pcChecks: Boolean) = buildJsonObject {
        put("id", id)
        if (unheld == true && pcChecks) put("unheld", true)
        if (checkpoint != null && pcChecks) put("checkpoint", checkpoint)
    }
}

class RuntimeTasksBackend(private val container: AppContainer, private val runtime: LinkRuntime) : TasksBackend {
    private val api get() = runtime.api
    override val connection get() = runtime.client.connection
    override val events get() = runtime.client.events

    override fun available(m: ApiMethod) = api.available(m)

    private fun idOf(id: Long) = buildJsonObject { put("id", id) }
    private fun Result<JsonElement>.unit(): Result<Unit> = map { }
    private fun bad(): Throwable = LinkException(LinkError.BadAnswer)

    override fun saved(): Flow<TasksData> = flow {
        // The database opens in the background; until then there is nothing to show.
        val dao = container.cacheDao() ?: return@flow
        emitAll(
            combine(dao.observeTasks(), dao.observeSnapshot("app.state")) { rows, state ->
                val list = rows.mapNotNull { (runCatching { Json.parseToJsonElement(it.raw) }.getOrNull() as? JsonObject)?.let(TasksParser::row) }
                val paused = runCatching { (Json.parseToJsonElement(state?.json ?: "") as? JsonObject)?.bool("paused") }.getOrNull()
                TasksData(list, paused ?: list.any { it.waiting?.kind == "paused" })
            },
        )
    }

    override suspend fun list(): Result<TasksData> = coroutineScope {
        val list = async { api.tasks.list() }
        val live = async { if (api.available(ApiMethods.TASKS_LIVE)) api.tasks.live().getOrNull() else null }
        val state = async { api.app.state().getOrNull() }
        val answer = list.await().getOrElse { return@coroutineScope Result.failure(it) }
        if (answer !is JsonArray) return@coroutineScope Result.failure(bad())
        container.cacheSync()?.applyTasks(answer)
        val rows = TasksParser.mergeLive(TasksParser.list(answer), TasksParser.live(live.await()))
        val paused = ((state.await() as? JsonObject)?.bool("paused")) ?: rows.any { it.waiting?.kind == "paused" }
        Result.success(TasksData(rows, paused))
    }

    override suspend fun search(q: String): Result<List<SearchTask>> = api.tasks.search(buildJsonObject { put("q", q) }).mapCatching { el ->
        (el as? JsonArray ?: throw bad()).mapNotNull { x ->
            val o = x as? JsonObject ?: return@mapNotNull null
            SearchTask(o.long("id") ?: return@mapNotNull null, o.str("title") ?: return@mapNotNull null, o.str("status"), o.str("project"), o.str("snippet"))
        }
    }

    override suspend fun setPaused(paused: Boolean) = (if (paused) api.control.pause() else api.control.resume()).unit()

    override suspend fun projects(): Result<List<String>> = api.projects.list().mapCatching { el ->
        (el as? JsonArray ?: throw bad()).mapNotNull { (it as? JsonObject)?.str("name") }
    }

    override suspend fun create(project: String, title: String, description: String) = api.tasksCreate(
        buildJsonObject { put("project", project); put("title", title); put("description", description) },
    ).unit()

    override suspend fun get(id: Long): Result<TaskDetail> = api.tasks.get(idOf(id)).mapCatching { TasksParser.detail(it) ?: throw bad() }

    override suspend fun diff(id: Long): Result<TaskDiff> = api.tasks.diff(idOf(id)).mapCatching { TasksParser.diff(it) }

    override suspend fun agents(): Result<List<AgentChoice>> = api.models.catalog().map { TasksParser.agents(it) }

    override suspend fun launchAnyway(id: Long): Result<LaunchAnswer> =
        api.tasks.launchAnyway(idOf(id)).map { launchAnswerOf(it) }

    override suspend fun reassign(id: Long, agent: String, reasoning: String) =
        api.tasks.reassign(buildJsonObject { put("id", id); put("agent", agent); put("reasoning", reasoning) }).unit()

    override suspend fun followup(id: Long, text: String) = api.tasks.followup(buildJsonObject { put("id", id); put("text", text) }).unit()
    override suspend fun retry(id: Long) = api.tasks.retry(idOf(id)).unit()
    override suspend fun undoJoin(id: Long, checkpoint: String?) = api.tasks.undoJoin(withCheckpoint(id, checkpoint)).unit()
    override suspend fun retryJoin(id: Long, checkpoint: String?) = api.tasks.retryJoin(withCheckpoint(id, checkpoint)).unit()
    private fun withCheckpoint(id: Long, checkpoint: String?) = buildJsonObject { put("id", id); if (checkpoint != null) put("checkpoint", checkpoint) }
    override suspend fun cancel(id: Long) = api.tasks.cancel(idOf(id)).unit()
    override suspend fun review(id: Long) = api.tasks.review(idOf(id)).unit()
    override suspend fun securityReview(project: String): Result<Long?> =
        api.projects.securityReview(buildJsonObject { put("name", project) }).map { (it as? JsonObject)?.long("id") }
    override suspend fun branch(project: String): Result<String?> =
        api.projects.branch(buildJsonObject { put("name", project) }).map { (it as? JsonObject)?.str("branch")?.takeIf { b -> b.isNotBlank() } }
    override suspend fun accept(id: Long, checkpoint: String?) =
        api.tasks.accept(TaskParams.accept(id, null, checkpoint, api.knowsSafetyGuards)).unit()
    override suspend fun undo(id: Long, checkpoint: String?) =
        api.tasks.undo(buildJsonObject { put("id", id); if (checkpoint != null) put("checkpoint", checkpoint) }).unit()

    override suspend fun decide(id: Long, approve: Boolean, hash: String) = api.tasks.approve(
        buildJsonObject {
            put("id", id)
            put("decision", if (approve) "approved" else "rejected")
            put("hash", hash)
        },
    ).unit()
}

/**
 * What the PC answered to «start anyway»: whether the queue stays paused and, when the task did not start yet
 * (outcome «waiting»), the reason in the PC's words. An engine without `outcome` only said `paused`: it counts as started.
 */
data class LaunchAnswer(val paused: Boolean, val waitingReason: String? = null)

internal fun launchAnswerOf(raw: JsonElement?): LaunchAnswer {
    val o = raw as? JsonObject ?: return LaunchAnswer(false)
    val reason = if (o.str("outcome") == "waiting") ((o["reason"] as? JsonObject)?.str("text")?.takeIf { it.isNotBlank() } ?: "") else null
    return LaunchAnswer(o.bool("paused"), reason)
}
