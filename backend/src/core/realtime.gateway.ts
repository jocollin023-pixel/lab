import { OnGatewayConnection, WebSocketGateway, WebSocketServer } from '@nestjs/websockets';
import type { Server, Socket } from 'socket.io';
import { AuthService } from '../common/auth';
import { EventBus } from '../common/events';

/**
 * Default socket.io namespace: per-user notification delivery and topic rooms
 * (script run output, job status, workspace status). Clients subscribe to a topic with
 * `subscribe` and the server checks access through registered topic authorizers.
 */
type Authorizer = (userId: string | null, id: string) => Promise<boolean>;

@WebSocketGateway({ cors: { origin: true, credentials: true } })
export class RealtimeGateway implements OnGatewayConnection {
  @WebSocketServer() server: Server;
  private static authorizers = new Map<string, Authorizer>();

  static registerTopic(prefix: string, fn: Authorizer) {
    RealtimeGateway.authorizers.set(prefix, fn);
  }

  constructor(
    private auth: AuthService,
    bus: EventBus,
  ) {
    bus.on('notification', ({ userId, notification }) => {
      this.server?.to('user:' + userId).emit('notification', notification);
    });
    bus.on('topic', ({ topic, event, data }) => {
      this.server?.to(topic).emit(event, data);
    });
  }

  handleConnection(client: Socket) {
    // Register handlers at once (an event that arrives before its handler exists is dropped) and let them
    // wait for the authentication.
    const authed = this.auth
      .resolve(client.handshake.headers as any)
      .catch(() => null)
      .then((user) => {
        client.data.user = user;

        if (user) client.join('user:' + user.id);

        return user;
      });

    client.on('subscribe', async (topic: string, ack?: (ok: boolean) => void) => {
      const user = await authed;
      const [prefix, id] = String(topic).split(':');
      const fn = RealtimeGateway.authorizers.get(prefix);
      const ok = !!fn && !!id && (await fn(user?.id ?? null, id).catch(() => false));

      if (ok) client.join(topic);

      ack?.(ok);
    });
    client.on('unsubscribe', (topic: string) => {
      authed.then(() => client.leave(String(topic)));
    });
  }
}
