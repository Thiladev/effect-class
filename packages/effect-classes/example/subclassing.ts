import { Effect, Ref } from "effect"
import * as EffectClass from "../src/EffectClass.js"
import * as Hook from "../src/Hook.js"


interface Transport {
    readonly name: string
    readonly send: (message: string) => Effect.Effect<void>
}

interface ChatTransport extends Transport {
    readonly channel: string
}

const console_: Transport = {
    name: "console",
    send: (message) => Effect.log(`[console] ${message}`),
}

const chat: ChatTransport = {
    name: "chat",
    channel: "#ops",
    send: (message) => Effect.log(`[chat #ops] ${message}`),
}


// Base class: captures a transport and a log of sent messages
class Notifier extends EffectClass.of({
    transport: Effect.succeed<Transport>(console_),
    sent: Ref.make<ReadonlyArray<string>>([]),
}) {
    override get [EffectClass.init]() {
        return Hook.make(Effect.log(`Notifier ready (${this.transport.name})`))
    }

    // Prototype methods (not arrow fields) so subclasses can call them through `super`
    notify(message: string) {
        return this.transport.send(message).pipe(
            Effect.andThen(Ref.update(this.sent, (sent) => [...sent, message])),
        )
    }

    get history() {
        return Ref.get(this.sent)
    }
}


// 1. Plain subclass: no new captures, overrides a method and calls the parent's
class LoudNotifier extends Notifier {
    override notify(message: string) {
        return super.notify(message.toUpperCase())
    }
}


// 2. Subclass with `.extend`: adds a capture, and replaces `transport` with a narrower type.
//    Allowed because ChatTransport is assignable to Transport; `this.transport.channel` is typed.
class ChatNotifier extends Notifier.extend({
    transport: Effect.succeed<ChatTransport>(chat),
    mentions: Effect.succeed(["@oncall"]),
}) {
    // Runs the parent's init first, then its own
    override get [EffectClass.init]() {
        return Hook.make(Hook.run(super[EffectClass.init]).pipe(
            Effect.andThen(Effect.log(`posting to ${this.transport.channel}`)),
        ))
    }

    override notify(message: string) {
        return super.notify(`${this.mentions.join(" ")} ${message}`)
    }
}


const program = Effect.gen(function*() {
    const loud = yield* LoudNotifier.make()
    yield* loud.notify("disk almost full")

    const chat = yield* ChatNotifier.make()
    yield* chat.notify("deploy finished")
    yield* chat.notify("all green")

    yield* Effect.log(yield* loud.history, yield* chat.history)
})

await Effect.runPromise(program)
