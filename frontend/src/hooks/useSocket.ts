import { useEffect, useRef } from 'react';
import { io, Socket } from 'socket.io-client';
import { resolveSocketUrl } from '@/lib/api';

const SOCKET_URL = resolveSocketUrl();

let globalSocket: Socket | null = null;

export const useSocket = (event: string, callback: (data?: any) => void) => {
  const callbackRef = useRef(callback);

  useEffect(() => {
    callbackRef.current = callback;
  }, [callback]);

  useEffect(() => {
    if (!globalSocket) {
      globalSocket = io(SOCKET_URL);
    }

    const handler = (data?: any) => {
      callbackRef.current(data);
    };

    globalSocket.on(event, handler);

    return () => {
      globalSocket?.off(event, handler);
    };
  }, [event]);
};
